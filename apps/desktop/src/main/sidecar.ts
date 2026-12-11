import { type ChildProcess, spawn } from 'node:child_process'
import {
  errorKindOf,
  PROTOCOL_VERSION,
  RpcClient,
  SidecarMethod,
  SidecarNotification,
  type BackendInfo,
  type CiclopCalibrateParams,
  type CiclopCalibration,
  type DepthPreviewNote,
  type DepthSensorsResult,
  type DepthStageParams,
  type DepthStageResult,
  type DepthStreamParams,
  type HealthResult,
  type LiveReconstructParams,
  type LogNote,
  type MeshUpdateNote,
  type PrepareMediaParams,
  type PrepareMediaResult,
  type ProgressNote,
  type ReconstructParams,
  type ReconstructResult,
  type Transport,
} from '@monoclejs/protocol'
import { Emitter } from './emitter'
import { interpreterLaunch, type PythonSource, resolvePython } from './python'
import type { SidecarStatus } from '../shared/ipc'
import { tagError, type JobKind } from '../shared/jobs'

interface SupervisorEvents extends Record<string, unknown> {
  status: SidecarStatus
  progress: ProgressNote
  log: LogNote
  meshUpdate: MeshUpdateNote
  depthPreview: DepthPreviewNote
}

const HEALTH_TIMEOUT_MS = 15_000
const MAX_RESTART_DELAY_MS = 10_000
// How long to let a killed sidecar exit on its own before we SIGKILL it, so a
// wedged process holding a multi-gigabyte model can never be orphaned.
const KILL_GRACE_MS = 2_000
// After this many consecutive failed starts, stop retrying and hold an error
// state so the UI can surface "engine needs setup" instead of looping forever
// (for example when no Python interpreter or the sidecar deps are present).
const MAX_RESTART_ATTEMPTS = 3
// Hard ceiling on a single reconstruction. Past this we treat the sidecar as
// wedged and forcibly restart it, so a stuck job never hangs the UI forever.
const RECONSTRUCT_TIMEOUT_MS = 15 * 60_000

/**
 * Owns the Python inference sidecar: spawns it, speaks JSON-RPC over stdio,
 * performs a health handshake, restarts it with backoff on unexpected exit, and
 * guarantees it is killed when the app quits. Nothing else in the app touches
 * the child process directly.
 */
export class SidecarSupervisor extends Emitter<SupervisorEvents> {
  private child: ChildProcess | null = null
  private client: RpcClient | null = null
  private torchDevice: string | null = null
  /** Running job ids by kind, so cancel can target one kind of work. */
  private readonly jobs = new Map<JobKind, Set<string>>()
  /** Each running job's settled promise, by id; see `settled`. */
  private readonly jobEnds = new Map<string, Promise<unknown>>()
  private nextJobNumber = 1
  /** Bumped by every `cancel` naming a kind; see `watchCancel`. */
  private readonly cancelEpochs = new Map<JobKind, number>()
  private status: SidecarStatus = 'stopped'
  private stopping = false
  private restartDelay = 500
  private restartAttempts = 0
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  /** A restart waiting for the running jobs to end (restartWhenIdle). */
  private restartPending = false

  constructor(
    private readonly sidecarDir: string,
    private readonly pythonPath = resolvePython({ sidecarDir }).path,
    // Extra environment for the child, merged over process.env. Points the sidecar
    // at bundled assets (e.g. MONOCLE_DA2_ONNX) without a global env. A function is
    // re-evaluated at every launch, so an on-demand pack installed after startup
    // (the DA3 stack on MONOCLE_EXTRA_SITE) takes effect on the next restart.
    private readonly extraEnv: NodeJS.ProcessEnv | (() => NodeJS.ProcessEnv) = {},
    /** Where the interpreter came from; a bundled one is started isolated. */
    private readonly pythonSource: PythonSource = 'system',
  ) {
    super()
  }

  getStatus(): SidecarStatus {
    return this.status
  }

  async start(): Promise<void> {
    if (this.status === 'starting' || this.status === 'ready') return
    this.clearRestartTimer()
    this.stopping = false
    this.restartAttempts = 0
    await this.launch()
  }

  private async launch(): Promise<void> {
    // Cancel any pending restart and kill a lingering child so a manual start
    // racing a scheduled restart cannot double-spawn and orphan a process.
    this.clearRestartTimer()
    this.killChild()
    this.setStatus('starting')
    // The child this launch started. A launch whose child was replaced or
    // killed meanwhile (an exit during the handshake, or stop then start) must
    // not act on its late result: that counted one failed start twice, and
    // could kill the newer child.
    let child: ChildProcess | null = null
    try {
      const extra = typeof this.extraEnv === 'function' ? this.extraEnv() : this.extraEnv
      const launch = interpreterLaunch(this.pythonSource, process.env)
      child = spawn(this.pythonPath, [...launch.args, '-m', 'monocle_sidecar'], {
        cwd: this.sidecarDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...launch.env, ...extra },
      })
      this.child = child
      child.on('error', (error) => this.onFailure(error.message))
      child.on('exit', (code) => this.onExit(code))
      child.stderr?.on('data', (buffer: Buffer) => {
        this.emit('log', { level: 'debug', message: buffer.toString().trimEnd() })
      })

      this.client = new RpcClient(
        childTransport(child, (message) => this.emit('log', { level: 'warn', message })),
      )
      this.client.onNotification<ProgressNote>(SidecarNotification.Progress, (note) =>
        this.emit('progress', note),
      )
      this.client.onNotification<LogNote>(SidecarNotification.Log, (note) => this.emit('log', note))
      this.client.onNotification<MeshUpdateNote>(SidecarNotification.MeshUpdate, (note) =>
        this.handleMeshUpdate(note),
      )
      this.client.onNotification<DepthPreviewNote>(SidecarNotification.DepthPreview, (note) =>
        this.handleDepthPreview(note),
      )

      const health = await withTimeout(
        this.client.request<HealthResult>(SidecarMethod.Health),
        HEALTH_TIMEOUT_MS,
      )
      if (this.child !== child) return
      if (health.protocolVersion !== PROTOCOL_VERSION) {
        throw new Error(
          `sidecar protocol ${health.protocolVersion} does not match app protocol ${PROTOCOL_VERSION}`,
        )
      }
      this.torchDevice = health.torchDevice
      this.restartDelay = 500
      this.restartAttempts = 0
      this.setStatus('ready')
    } catch (error) {
      if (child !== null && this.child !== child) return
      this.onFailure(error instanceof Error ? error.message : String(error))
    }
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.clearRestartTimer()
    this.killChild()
    this.setStatus('stopped')
  }

  /**
   * Stop and start the sidecar so it respawns with a freshly-evaluated
   * environment. Used after the DA3 pack installs, so the new process sees the
   * pack's torch on its import path.
   */
  async restart(): Promise<void> {
    this.restartPending = false
    await this.stop()
    await this.start()
  }

  /** True while any job (a build, an import, a live preview, a sensor
   * stream) is running. */
  busy(): boolean {
    for (const running of this.jobs.values()) if (running.size > 0) return true
    return false
  }

  /**
   * Restart now if nothing is running, else as soon as the last job ends. For
   * a change the engine only picks up on start (the DA3 pack installed or
   * removed): restarting at once killed whatever scan was running.
   */
  async restartWhenIdle(): Promise<void> {
    if (this.busy()) {
      this.restartPending = true
      return
    }
    await this.restart()
  }

  async listBackends(): Promise<BackendInfo[]> {
    return this.requireClient().request<BackendInfo[]>(SidecarMethod.ListBackends)
  }

  /** The reconstruction compute device the sidecar reported at health, or null
   * before the first successful handshake. Drives the capability advisor. */
  getDevice(): string | null {
    return this.torchDevice
  }

  /**
   * Ingest a dropped-in video or image folder into a session's frames directory,
   * selecting sharp, well-spread keyframes. Subject to the reconstruct timeout,
   * since a long video decode is the slow part; a wedged decode recovers the same
   * way a wedged reconstruction does.
   */
  async prepareMedia(params: PrepareMediaParams): Promise<PrepareMediaResult> {
    return this.runJob('import', (jobId) =>
      this.requestOrRecover(
        this.requireClient().request<PrepareMediaResult>(SidecarMethod.PrepareMedia, {
          ...params,
          jobId,
        }),
        'media import',
      ),
    )
  }

  async reconstruct(params: ReconstructParams): Promise<ReconstructResult> {
    return this.runJob('reconstruct', (jobId) =>
      this.requestOrRecover(
        this.requireClient().request<ReconstructResult>(SidecarMethod.Reconstruct, {
          ...params,
          jobId,
        }),
        'reconstruction',
      ),
    )
  }

  /** Calibrate a Ciclop from a staged session; resolves the calibration. */
  async ciclopCalibrate(params: CiclopCalibrateParams): Promise<CiclopCalibration> {
    return this.runJob('calibrate', (jobId) =>
      this.requestOrRecover(
        this.requireClient().request<CiclopCalibration>(SidecarMethod.CiclopCalibrate, {
          ...params,
          jobId,
        }),
        'calibration',
      ),
    )
  }

  /**
   * Run one sidecar job under a fresh id, tracked by kind so `cancel` can stop
   * it alone. A failure the sidecar typed comes back as `[kind] message` (see
   * shared/jobs.ts), since Electron forwards only the message to the renderer.
   */
  private async runJob<T>(kind: JobKind, start: (jobId: string) => Promise<T>): Promise<T> {
    const jobId = `${kind}-${this.nextJobNumber++}`
    const running = this.jobs.get(kind) ?? new Set<string>()
    running.add(jobId)
    this.jobs.set(kind, running)
    const request = start(jobId)
    this.jobEnds.set(
      jobId,
      request.catch(() => undefined),
    )
    try {
      return await request
    } catch (error) {
      const typed = errorKindOf(error)
      if (typed && error instanceof Error) throw new Error(tagError(typed, error.message))
      throw error
    } finally {
      running.delete(jobId)
      this.jobEnds.delete(jobId)
      if (this.restartPending && !this.busy()) void this.restart()
    }
  }

  /**
   * Wait until the running jobs of these kinds have ended, or `timeoutMs`
   * passes; true if they ended. It stops nothing: cancel first. The sensor
   * relay uses it so the sidecar's depth stream has let go of the sensor
   * (its job ends after the helper exits) before the relay opens it.
   */
  async settled(kinds: readonly JobKind[], timeoutMs: number): Promise<boolean> {
    const ends = kinds.flatMap((kind) =>
      [...(this.jobs.get(kind) ?? [])].map((id) => this.jobEnds.get(id)),
    )
    if (ends.length === 0) return true
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<false>(
      (resolve) => (timer = setTimeout(() => resolve(false), timeoutMs)),
    )
    const ended = Promise.all(ends).then(() => true as const)
    const result = await Promise.race([ended, timeout])
    clearTimeout(timer)
    return result
  }

  /**
   * Await a heavy sidecar request under the reconstruct timeout. On timeout the
   * sidecar is wedged, so restart it and reject, letting the renderer clear its
   * busy state instead of hanging. Other errors pass through unchanged.
   */
  private async requestOrRecover<T>(request: Promise<T>, label: string): Promise<T> {
    try {
      return await withTimeout(request, RECONSTRUCT_TIMEOUT_MS)
    } catch (error) {
      if (error instanceof JobTimeout) {
        this.emit('log', {
          level: 'error',
          message: `${label} timed out; restarting the inference engine`,
        })
        this.restartAttempts = 0
        this.killChild()
        this.setStatus('error')
        this.scheduleRestart()
        throw new Error(tagError('timeout', `${label} timed out`))
      }
      throw error
    }
  }

  /**
   * Start an experimental live reconstruction. Resolves when the app cancels
   * (which ends the scan); the sidecar streams `meshUpdate` events meanwhile.
   * Not subject to the reconstruct timeout, since it runs for the whole scan.
   */
  async liveReconstruct(params: LiveReconstructParams): Promise<unknown> {
    return this.runJob('live', (jobId) =>
      this.requireClient().request(SidecarMethod.LiveReconstruct, { ...params, jobId }),
    )
  }

  /** Whether depth camera support is built and which sensors are plugged in. */
  async depthSensors(): Promise<DepthSensorsResult> {
    return this.runJob('depth', (jobId) =>
      this.requestOrRecover(
        this.requireClient().request<DepthSensorsResult>(SidecarMethod.DepthSensors, { jobId }),
        'depth sensor listing',
      ),
    )
  }

  /**
   * Stream a depth sensor's previews (`depthPreview` events). Resolves when the
   * app cancels the `depth` kind; like live, it runs as long as the user wants.
   */
  async depthStream(params: DepthStreamParams): Promise<unknown> {
    return this.runJob('depth', (jobId) =>
      this.requireClient().request(SidecarMethod.DepthStream, { ...params, jobId }),
    )
  }

  /** Write the streaming sensor's depth beside one staged color frame. */
  async depthStage(params: DepthStageParams): Promise<DepthStageResult> {
    return this.runJob('depth', (jobId) =>
      this.requireClient().request<DepthStageResult>(SidecarMethod.DepthStage, {
        ...params,
        jobId,
      }),
    )
  }

  /**
   * Stop the running jobs of the given kinds, leaving the others alone: ending
   * a live scan must not abort an import. Fire-and-forget; each stopped request
   * rejects (or, for live, resolves) on its own. No-op without a ready client.
   */
  async cancel(kinds: readonly JobKind[]): Promise<void> {
    for (const kind of kinds) this.cancelEpochs.set(kind, (this.cancelEpochs.get(kind) ?? 0) + 1)
    if (!this.client || this.status !== 'ready') return
    for (const kind of kinds) {
      for (const jobId of this.jobs.get(kind) ?? []) {
        try {
          this.client.notify(SidecarMethod.Cancel, { jobId })
        } catch {
          // The pipe is already gone, so there is nothing left to cancel.
        }
      }
    }
  }

  /**
   * Forward a live mesh update unless it comes from a live job that has ended.
   * A stopped job can still finish the frame it was fusing, and its late note
   * must not reach a newer scan's preview.
   */
  handleMeshUpdate(note: MeshUpdateNote): void {
    if (note.jobId && !this.jobs.get('live')?.has(note.jobId)) return
    this.emit('meshUpdate', note)
  }

  /** Forward a depth preview unless its stream has ended (same reason as above). */
  handleDepthPreview(note: DepthPreviewNote): void {
    if (note.jobId && !this.jobs.get('depth')?.has(note.jobId)) return
    this.emit('depthPreview', note)
  }

  /**
   * A check that turns true once `cancel` names `kind` after this call. A caller
   * that awaits before starting a job (path checks, session setup) uses it, so
   * a Stop pressed during that wait is not lost to a job not yet registered.
   */
  watchCancel(kind: JobKind): () => boolean {
    const epoch = this.cancelEpochs.get(kind) ?? 0
    return () => (this.cancelEpochs.get(kind) ?? 0) !== epoch
  }

  /**
   * Terminate the child and drop our references. Sends SIGTERM, then SIGKILL
   * after a grace period if it has not exited, so we never orphan the process.
   */
  private killChild(): void {
    const child = this.child
    this.child = null
    this.client = null
    if (!child) return
    // Detach the launch-installed lifecycle listeners before killing. Otherwise
    // this deliberately-killed child fires 'exit' asynchronously, after a
    // replacement has already spawned, and onExit would tear down the healthy
    // replacement and schedule yet another restart.
    child.removeAllListeners('exit')
    child.removeAllListeners('error')
    child.kill()
    if (child.exitCode !== null || child.signalCode !== null) return
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
    }, KILL_GRACE_MS)
    child.once('exit', () => clearTimeout(timer))
  }

  private requireClient(): RpcClient {
    if (!this.client || this.status !== 'ready') {
      throw new Error('sidecar is not ready')
    }
    return this.client
  }

  private setStatus(status: SidecarStatus): void {
    this.status = status
    this.emit('status', status)
  }

  private onFailure(message: string): void {
    this.emit('log', { level: 'error', message: `sidecar: ${message}` })
    this.setStatus('error')
    this.killChild()
    this.scheduleRestart()
  }

  private onExit(code: number | null): void {
    if (this.stopping) return
    this.emit('log', { level: 'warn', message: `sidecar exited with code ${code}` })
    this.setStatus('error')
    this.killChild()
    this.scheduleRestart()
  }

  private scheduleRestart(): void {
    if (this.stopping) return
    // Never leak a pending restart: a second failure must replace, not stack, the
    // timer, or two timers both fire launch() and double-spawn the sidecar.
    this.clearRestartTimer()
    this.restartAttempts += 1
    if (this.restartAttempts > MAX_RESTART_ATTEMPTS) {
      this.emit('log', {
        level: 'error',
        message:
          'sidecar failed to start repeatedly; giving up. Check that Python and the sidecar dependencies are installed.',
      })
      this.setStatus('error')
      return
    }
    const delay = this.restartDelay
    this.restartDelay = Math.min(this.restartDelay * 2, MAX_RESTART_DELAY_MS)
    const timer = setTimeout(() => {
      // Only clear the handle if it still points at this timer, so a newer
      // scheduled restart is not silently orphaned.
      if (this.restartTimer === timer) this.restartTimer = null
      if (!this.stopping) void this.launch()
    }, delay)
    this.restartTimer = timer
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
  }
}

/**
 * Wrap the child's stdio as an RPC transport. Writing to a pipe whose reader has
 * died raises EPIPE as an asynchronous 'error' on the stream; with no listener
 * Node rethrows it, which in Electron's main process is an uncaught exception.
 * The listener turns it into a log line: the child's own exit event drives the
 * restart, and the pending request is rejected by the client on close.
 */
export function childTransport(
  child: ChildProcess,
  onWriteError: (message: string) => void,
): Transport {
  child.stdin?.on('error', (error: Error) => onWriteError(`sidecar stdin: ${error.message}`))
  return {
    send: (data) => {
      const stdin = child.stdin
      // Throw rather than drop: RpcClient rejects a request whose send throws,
      // so the caller hears about a dead pipe now instead of waiting forever.
      if (!stdin || stdin.destroyed || !stdin.writable) {
        throw new Error('sidecar stdin is closed')
      }
      stdin.write(data)
    },
    onData: (listener) => {
      child.stdout?.on('data', (buffer: Buffer) => listener(new Uint8Array(buffer)))
    },
    onClose: (listener) => {
      child.on('close', listener)
    },
  }
}

/** Our own timeout, told apart by type: a sidecar error may also say "timed out". */
class JobTimeout extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new JobTimeout(`timed out after ${ms}ms`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}
