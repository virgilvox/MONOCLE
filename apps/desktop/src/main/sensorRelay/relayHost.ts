/**
 * Main's side of the sensor relay: forks the relay's utility process for
 * each stream, gives it one end of a MessageChannel and the renderer the
 * other, and passes the relay's events on. One stream at a time: starting
 * again stops the previous one first, since a sensor opens for one process.
 */

import { EventEmitter } from 'node:events'
import type { MessagePortMain, WebContents } from 'electron'
import type { FrameTags, RelayEvent, RelayStats, RelayStopResult } from '../../shared/sensorRelay'
import type { HelperLaunch } from './helper'
import type { RelayCommand, RelayReport } from './messages'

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
}

const NO_STATS: RelayStats = { received: 0, missed: 0, fps: 0, recorded: 0, recordPeakQueue: 0 }

export class SensorRelayHost extends EventEmitter<{ event: [RelayEvent] }> {
  private readonly entry: string
  private readonly deps: RelayHostDeps
  private readonly portChannel: string
  private running: Running | null = null
  /** Starts and stops run one at a time, so two quick starts never leave a relay behind. */
  private lock: Promise<unknown> = Promise.resolve()

  constructor(entry: string, deps: RelayHostDeps, portChannel: string) {
    super()
    this.entry = entry
    this.deps = deps
    this.portChannel = portChannel
  }

  get active(): boolean {
    return this.running !== null
  }

  /** Start streaming; frames go to `target` on a port sent over `portChannel`. */
  start(launch: HelperLaunch, target: FrameTarget, recordDir?: string): Promise<void> {
    return this.serial(() => this.startNow(launch, target, recordDir))
  }

  setTags(tags: FrameTags): void {
    this.running?.child.postMessage({ type: 'tags', tags })
  }

  /** Stop the stream and wait for the recording to close. Null when nothing ran. */
  stop(): Promise<StopResult | null> {
    return this.serial(() => this.stopNow())
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const result = this.lock.then(task)
    this.lock = result.catch(() => undefined)
    return result
  }

  private async startNow(
    launch: HelperLaunch,
    target: FrameTarget,
    recordDir?: string,
  ): Promise<void> {
    await this.stopNow()
    const child = this.deps.fork(this.entry)
    const { port1, port2 } = this.deps.channel()
    let settle: (result: StopResult | null) => void = () => {}
    const stopped = new Promise<StopResult | null>((resolve) => (settle = resolve))
    const running: Running = {
      child,
      stopped,
      release: this.deps.keepAwake?.() ?? (() => {}),
      stats: NO_STATS,
    }
    this.running = running
    child.on('message', (report) => {
      if (report?.type !== 'event') return
      const event = report.event
      if (event.kind === 'stats') running.stats = event.stats
      this.emit('event', event)
      if (event.kind === 'stopped') {
        settle({ stats: event.stats, recording: event.recording })
        this.finish(running)
      }
    })
    child.on('exit', () => {
      // An exit before 'stopped' means the relay crashed. Report it, then
      // report the stop the relay never sent, so the page leaves streaming.
      if (this.running === running) {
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
    return result
  }

  private finish(running: Running): void {
    if (this.running === running) this.running = null
    running.release()
    running.release = () => {}
    running.child.kill()
  }
}
