/**
 * The relay's core, free of Electron so it runs under vitest: start the
 * sensor helper, hand every frame to a sink (the fusion worker's port in the
 * app), record it if asked, and report what is happening.
 *
 * A recording runs from the start (`recordDir`) or between `startRecording`
 * and `stopRecording` while the stream goes on, so a hand-held scan keeps
 * the frames it tracked and none of the framing before it.
 *
 * Gaps are counted from the sensor's own frame index, so a frame the sensor
 * or the helper dropped shows up even though the relay never saw it.
 */

import type {
  DepthFrameMessage,
  EncodedImage,
  FrameTags,
  RecordingSummary,
  RelayEvent,
  RelayStats,
  SensorMeta,
} from '../../shared/sensorRelay'
import { type HelperLaunch, SensorHelper } from './helper'
import { DepthRecorder } from './recorder'

export type { RelayEvent, RelayStats }

export interface RelayOptions {
  launch: HelperLaunch
  /** Record every frame, from the first, into this directory. */
  recordDir?: string
  /**
   * Receives each frame, with its colour when the sensor sent one; may take
   * ownership of `frame.depth` and the colour's bytes.
   */
  sink: (frame: DepthFrameMessage) => void
  onEvent: (event: RelayEvent) => void
  statsIntervalMs?: number
  /** Injected for tests. */
  createHelper?: (launch: HelperLaunch) => SensorHelper
}

export class SensorRelay {
  private readonly options: RelayOptions
  private helper: SensorHelper | null = null
  private meta: SensorMeta | null = null
  /** The running recording; frames go to it while it is set. */
  private recorder: Promise<DepthRecorder | null> | null = null
  /** The recorder once created, for stats without waiting. */
  private recorderNow: DepthRecorder | null = null
  /** A recording asked for before the sensor said what it is; it starts with the meta. */
  private recordPending: string | null
  private timer: ReturnType<typeof setInterval> | null = null
  private received = 0
  private missed = 0
  private lastIndex: number | null = null
  private windowStart = Date.now()
  private windowFrames = 0
  private fps = 0
  private firstFrameAt = 0
  private lastFrameAt = 0
  private tags: FrameTags = {}
  /** A colour image waiting for its depth frame, which comes next. */
  private colour: { index: number; colour: EncodedImage } | null = null
  private stopping: Promise<void> | null = null

  constructor(options: RelayOptions) {
    this.options = options
    this.recordPending = options.recordDir ?? null
  }

  start(): void {
    if (this.helper) return
    const helper = (this.options.createHelper ?? ((l) => new SensorHelper(l)))(this.options.launch)
    this.helper = helper
    helper.on('message', (message) => {
      if (message.kind === 'meta') this.onMeta(message.meta)
      else if (message.kind === 'frame') this.onFrame(message.frame)
      else if (message.kind === 'colour') this.colour = message
      else this.options.onEvent({ kind: 'error', message: message.message })
    })
    helper.on('error', (message) => this.options.onEvent({ kind: 'error', message }))
    helper.on('exit', (code) => {
      if (this.stopping) return
      const detail = helper.log.trim().split('\n').pop()
      this.options.onEvent({
        kind: 'error',
        message: `The depth sensor stopped (exit ${code ?? 'signal'})${detail ? `: ${detail}` : '.'}`,
      })
      void this.stop()
    })
    const interval = this.options.statsIntervalMs ?? 1000
    this.timer = setInterval(
      () => this.options.onEvent({ kind: 'stats', stats: this.stats() }),
      interval,
    )
  }

  /**
   * Tags for the frames that arrive from now on, written into the recording
   * (the turntable angle, for instance), and passed on to the helper. Pass
   * `{}` to clear them.
   */
  setTags(tags: FrameTags): void {
    this.tags = { ...tags }
    if (tags.degrees !== undefined) this.helper?.tell({ degrees: tags.degrees })
  }

  /**
   * Record the frames that arrive from now on into `dir`. Resolves once the
   * recording is open (or, before the sensor's meta, once it is set to open
   * with it); rejects when one is already running or the folder is taken.
   */
  async startRecording(dir: string): Promise<void> {
    if (this.stopping) throw new Error('The depth camera is stopping.')
    if (this.recorder || this.recordPending) throw new Error('A recording is already running.')
    if (!this.meta) {
      this.recordPending = dir
      return
    }
    if (!(await this.openRecorder(dir, this.meta))) throw new Error('Could not start recording.')
  }

  /**
   * Stop recording and close the files, while the stream goes on. Resolves
   * the summary, or null when nothing was recording.
   */
  async stopRecording(): Promise<RecordingSummary | null> {
    const running = this.recorder
    this.recorder = null
    this.recordPending = null
    const recorder = await (running ?? Promise.resolve(null)).catch(() => null)
    return recorder ? recorder.close() : null
  }

  /** Stop the helper, finish the recording, and report once. Safe to call twice. */
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      if (this.timer) clearInterval(this.timer)
      await this.helper?.stop()
      const recorder = await (this.recorder ?? Promise.resolve(null)).catch(() => null)
      const recording = recorder ? await recorder.close() : null
      this.options.onEvent({ kind: 'stopped', stats: this.finalStats(), recording })
    })()
    return this.stopping
  }

  /** Totals so far; fps is over the last stats interval. */
  stats(): RelayStats {
    const now = Date.now()
    const span = (now - this.windowStart) / 1000
    if (span >= 0.5) {
      this.fps = this.windowFrames / span
      this.windowStart = now
      this.windowFrames = 0
    }
    return {
      received: this.received,
      missed: this.missed,
      fps: Math.round(this.fps * 10) / 10,
      recorded: this.recorderNow?.written ?? 0,
      recordPeakQueue: this.recorderNow?.peakQueue ?? 0,
    }
  }

  private onMeta(meta: SensorMeta): void {
    this.meta = meta
    this.options.onEvent({ kind: 'meta', meta })
    const dir = this.recordPending
    this.recordPending = null
    if (dir) void this.openRecorder(dir, meta)
  }

  /** Open a recording in `dir`; resolves null (and reports why) when it cannot. */
  private openRecorder(dir: string, meta: SensorMeta): Promise<DepthRecorder | null> {
    const recorder: Promise<DepthRecorder | null> = DepthRecorder.create(dir, meta).then(
      (created) => (this.recorderNow = created),
      (error: unknown) => {
        // A failed recording does not block the next one.
        if (this.recorder === recorder) this.recorder = null
        this.options.onEvent({
          kind: 'error',
          message: `Could not start recording: ${String(error)}`,
        })
        return null
      },
    )
    this.recorder = recorder
    return recorder
  }

  /** Totals at the end; fps is over the whole run, first frame to last. */
  private finalStats(): RelayStats {
    const span = (this.lastFrameAt - this.firstFrameAt) / 1000
    const fps = span > 0 ? (this.received - 1) / span : 0
    return { ...this.stats(), fps: Math.round(fps * 10) / 10 }
  }

  private onFrame(received: DepthFrameMessage): void {
    const colour = this.colour?.index === received.index ? this.colour.colour : undefined
    this.colour = null
    if (this.stopping) return
    const frame = colour ? { ...received, colour } : received
    const now = Date.now()
    if (this.received === 0) this.firstFrameAt = now
    this.lastFrameAt = now
    this.received++
    this.windowFrames++
    if (this.lastIndex !== null && frame.index > this.lastIndex + 1) {
      this.missed += frame.index - this.lastIndex - 1
    }
    this.lastIndex = frame.index
    if (this.recorder) {
      // The sink may transfer the frame's buffers, so the recorder gets copies.
      const copy = {
        ...frame,
        depth: frame.depth.slice(),
        ...(colour ? { colour: { ...colour, data: colour.data.slice() } } : {}),
      }
      const tags = this.tags
      void this.recorder.then((recorder) => recorder?.write(copy, tags))
    }
    this.options.sink(frame)
  }
}
