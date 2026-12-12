/**
 * Main's side of the sensor relay: forks the relay's utility process for
 * each stream, gives it one end of a MessageChannel and the renderer the
 * other, and passes the relay's events on. One stream at a time: starting
 * again stops the previous one first, since a sensor opens for one process.
 */

import { EventEmitter } from 'node:events'
import type { MessagePortMain, WebContents } from 'electron'
import type {
  FrameTags,
  RecordingSummary,
  RelayEvent,
  RelayStats,
  RelayStopResult,
} from '../../shared/sensorRelay'
import type { HelperLaunch } from './helper'
import type { RelayCommand, RelayQuestion, RelayReport } from './messages'

/** The parts of Electron's utilityProcess and MessageChannelMain the host uses. */
export interface RelayChild {
  postMessage(message: RelayCommand, transfer?: MessagePortMain[]): void
  on(event: 'message', listener: (message: RelayReport) => void): this
  on(event: 'exit', listener: (code: number) => void): this
  kill(): boolean
}

export interface RelayHostDeps {
  fork(entry: string): RelayChild
  channel(): { port1: MessagePortMain; port2: MessagePortMain }
  /**
   * Keep the app from being throttled while it streams (App Nap on macOS
   * slows the timers that pace the sensor). Returns the release function.
   */
  keepAwake?(): () => void
}

/** Where the renderer's end of the frames port is sent: the page's web contents. */
export type FrameTarget = Pick<WebContents, 'postMessage'>

export type StopResult = RelayStopResult

/** If the relay does not report stopping in this long, it is killed. */
const STOP_TIMEOUT_MS = 8000

interface Running {
  child: RelayChild
  stopped: Promise<StopResult | null>
  release: () => void
  /** The relay's latest numbers, reported if it crashes. */
  stats: RelayStats
  /** Whether the page has been told this run stopped. */
  reported: boolean
  /** Questions waiting for the relay's reply, by id. */
  questions: Map<number, Question>
}

interface Question {
  type: RelayQuestion['type']
  resolve(value: RecordingSummary | null): void
  reject(error: Error): void
}

const NO_STATS: RelayStats = { received: 0, missed: 0, fps: 0, recorded: 0, recordPeakQueue: 0 }

export class SensorRelayHost extends EventEmitter<{ event: [RelayEvent] }> {
  private readonly entry: string
  private readonly deps: RelayHostDeps
  private readonly portChannel: string
  private running: Running | null = null
  /** Starts and stops run one at a time, so two quick starts never leave a relay behind. */
  private lock: Promise<unknown> = Promise.resolve()
  /**
   * Bumped by every start and stop as it is asked for. A start whose
   * preparation is still running when a later request arrives gives up, so a
   * Stop pressed while the sensor is being freed is not undone afterwards.
   */
  private generation = 0
  private nextQuestion = 1

  constructor(entry: string, deps: RelayHostDeps, portChannel: string) {
    super()
    this.entry = entry
    this.deps = deps
    this.portChannel = portChannel
  }

  get active(): boolean {
    return this.running !== null
  }

  /**
   * Start streaming; frames go to `target` on a port sent over `portChannel`.
   * `prepare` runs first, inside the queue (freeing the sensor from another
   * process, say). Resolves false when a later start or stop overtook this
   * one, which then never starts.
   */
  start(
    launch: HelperLaunch,
    target: FrameTarget,
    recordDir?: string,
    prepare?: () => Promise<void>,
  ): Promise<boolean> {
    const generation = ++this.generation
    return this.serial(async () => {
      await this.stopNow()
      if (prepare) await prepare()
      if (generation !== this.generation) return false
      this.startNow(launch, target, recordDir)
      return true
    })
  }

  setTags(tags: FrameTags): void {
    this.running?.child.postMessage({ type: 'tags', tags })
  }

  /** Record the stream from now into `dir`; rejects when nothing streams or it cannot. */
  async record(dir: string): Promise<void> {
    await this.ask({ type: 'record', dir })
  }

  /** Stop recording while the stream goes on. Null when nothing was recording. */
  endRecording(): Promise<RecordingSummary | null> {
    return this.running ? this.ask({ type: 'endRecording' }) : Promise.resolve(null)
  }

  private ask(question: RelayQuestion): Promise<RecordingSummary | null> {
    const running = this.running
    if (!running) return Promise.reject(new Error('The depth camera is not streaming.'))
    const id = this.nextQuestion++
    return new Promise((resolve, reject) => {
      running.questions.set(id, { type: question.type, resolve, reject })
      running.child.postMessage({ ...question, id })
    })
  }

  /** Stop the stream and wait for the recording to close. Null when nothing ran. */
  stop(): Promise<StopResult | null> {
    this.generation++
    return this.serial(() => this.stopNow())
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const result = this.lock.then(task)
    this.lock = result.catch(() => undefined)
    return result
  }

  private startNow(launch: HelperLaunch, target: FrameTarget, recordDir?: string): void {
    const child = this.deps.fork(this.entry)
    const { port1, port2 } = this.deps.channel()
    let settle: (result: StopResult | null) => void = () => {}
    const stopped = new Promise<StopResult | null>((resolve) => (settle = resolve))
    const running: Running = {
      child,
      stopped,
      release: this.deps.keepAwake?.() ?? (() => {}),
      stats: NO_STATS,
      reported: false,
      questions: new Map(),
    }
    this.running = running
    child.on('message', (report) => {
      if (report?.type === 'reply') {
        const question = running.questions.get(report.id)
        running.questions.delete(report.id)
        if (report.error !== undefined) question?.reject(new Error(report.error))
        else question?.resolve(report.value ?? null)
        return
      }
      if (report?.type !== 'event') return
      const event = report.event
      if (event.kind === 'stats') running.stats = event.stats
      this.emit('event', event)
      if (event.kind === 'stopped') {
        running.reported = true
        settle({ stats: event.stats, recording: event.recording })
        this.finish(running)
      }
    })
    child.on('exit', () => {
      // An exit before 'stopped' means the relay crashed. Report it, then
      // report the stop the relay never sent, so the page leaves streaming.
      if (this.running === running) {
        running.reported = true
        this.finish(running)
        this.emit('event', {
          kind: 'error',
          message: 'The depth sensor relay stopped unexpectedly.',
        })
        this.emit('event', { kind: 'stopped', stats: running.stats, recording: null })
      }
      settle(null)
    })
    target.postMessage(this.portChannel, null, [port2])
    child.postMessage({ type: 'start', launch, ...(recordDir ? { recordDir } : {}) }, [port1])
  }

  private async stopNow(): Promise<StopResult | null> {
    const running = this.running
    if (!running) return null
    running.child.postMessage({ type: 'stop' })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<null>(
      (resolve) => (timer = setTimeout(() => resolve(null), STOP_TIMEOUT_MS)),
    )
    const result = await Promise.race([running.stopped, timeout])
    clearTimeout(timer)
    this.finish(running)
    // Killed for taking too long: the relay never said it stopped, so say it
    // here, or the page would stay on streaming.
    if (!running.reported) {
      running.reported = true
      this.emit('event', { kind: 'stopped', stats: running.stats, recording: null })
    }
    return result
  }

  private finish(running: Running): void {
    if (this.running === running) this.running = null
    // A recording never started; one being ended was closed by the stop,
    // and its summary went out with 'stopped'.
    for (const question of running.questions.values()) {
      if (question.type === 'record') question.reject(new Error('The depth camera stopped.'))
      else question.resolve(null)
    }
    running.questions.clear()
    running.release()
    running.release = () => {}
    running.child.kill()
  }
}
