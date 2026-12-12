/**
 * Starting and stopping the Python sensor helper
 * (`python -m monocle_sidecar.sensors.serve`), which owns the depth sensor
 * and streams it on stdout. The relay's twin of the sidecar's `feed.py`: the
 * helper stops when its stdin closes, and is killed if it does not within
 * the grace period (a native driver can hang while closing).
 */

import { type ChildProcess, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import type { SimulatedScene } from '../../shared/sensorRelay'
import { interpreterLaunch, type PythonResolution } from '../python'
import { WireDecoder, type WireMessage } from './wire'

export type SensorSource = 'openni2' | 'fake'

export interface HelperLaunch {
  command: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
}

/** What the helper should open. */
export interface HelperRequest {
  sensor: SensorSource
  uri?: string
  /** The simulated sensor's scene. */
  scene?: SimulatedScene
  /**
   * A recording folder the simulated sensor plays instead of drawing its
   * scene (sidecar/monocle_sidecar/sensors/replay.py). A test hook: main
   * sets it from MONOCLE_REPLAY_DIR in development builds only, so the app's
   * whole live path can run on a public dataset and be scored against it.
   */
  replayDir?: string
}

/** The command line for the helper, run the way the sidecar itself is run. */
export function helperLaunch(
  python: PythonResolution,
  sidecarDir: string,
  request: HelperRequest,
  env: NodeJS.ProcessEnv,
): HelperLaunch {
  const launch = interpreterLaunch(python.source, env)
  const args = [...launch.args, '-m', 'monocle_sidecar.sensors.serve']
  if (request.sensor === 'fake' && request.replayDir) {
    args.push('--sensor', 'replay', '--dir', request.replayDir)
  } else {
    args.push('--sensor', request.sensor)
    if (request.uri) args.push('--uri', request.uri)
    if (request.scene) args.push('--scene', request.scene)
  }
  // A plain copy: process.env is an exotic object that structured clone (the
  // utility process's postMessage) refuses.
  return { command: python.path, args, cwd: sidecarDir, env: { ...launch.env } }
}

/** Keep this much of the helper's stderr, to explain a crash. */
const STDERR_KEEP = 4096

export interface SensorHelperEvents {
  message: [WireMessage]
  /** The stream broke or the helper could not start. */
  error: [string]
  /** The helper is gone and its output fully read (or it never started). */
  exit: [number | null]
}

export class SensorHelper extends EventEmitter<SensorHelperEvents> {
  private readonly child: ChildProcess
  private readonly decoder = new WireDecoder()
  private stderr = ''
  private exited = false

  constructor(launch: HelperLaunch, spawnFn: typeof spawn = spawn) {
    super()
    this.child = spawnFn(launch.command, launch.args, {
      cwd: launch.cwd,
      env: launch.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stdout?.on('data', (chunk: Buffer) => this.onData(chunk))
    this.child.stderr?.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-STDERR_KEEP)
    })
    this.child.on('error', (error) =>
      this.emit('error', `The sensor helper did not start: ${error.message}`),
    )
    // 'close', not 'exit': it comes after the last of stdout (so a FAIL line
    // the helper wrote just before exiting is read first), and it also comes
    // when the spawn itself failed (a missing interpreter), where 'exit' never does.
    this.child.on('close', (code) => {
      this.exited = true
      this.emit('exit', code)
    })
    // Writing to a helper that has gone raises EPIPE on stdin; the exit event reports it.
    this.child.stdin?.on('error', () => {})
  }

  /** The tail of the helper's stderr, for a report when it fails. */
  get log(): string {
    return this.stderr
  }

  /**
   * Tell the helper something about the frames to come, as one JSON line on
   * its stdin: `{ degrees }`, the turntable's angle, which the simulated
   * sensor turns its object to. A real sensor's helper ignores it.
   */
  tell(command: Record<string, unknown>): void {
    if (this.exited || !this.child.stdin?.writable) return
    this.child.stdin.write(`${JSON.stringify(command)}\n`)
  }

  /** Ask the helper to stop by closing its stdin; kill it after `graceMs`. */
  async stop(graceMs = 3000): Promise<void> {
    if (this.exited) return
    const done = new Promise<void>((resolve) => this.once('exit', () => resolve()))
    this.child.stdin?.end()
    const timer = setTimeout(() => this.child.kill('SIGKILL'), graceMs)
    await done
    clearTimeout(timer)
  }

  private onData(chunk: Buffer): void {
    let messages: WireMessage[]
    try {
      messages = this.decoder.push(chunk)
    } catch (error) {
      this.emit('error', `The sensor helper sent a broken stream: ${(error as Error).message}`)
      this.child.kill('SIGKILL')
      return
    }
    for (const message of messages) this.emit('message', message)
  }
}
