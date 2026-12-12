/**
 * The relay's core, free of Electron so it runs under vitest: start the
 * sensor helper, hand every frame to a sink (the fusion worker's port in the
 * app), record it if asked, and report what is happening.
 *
 * Gaps are counted from the sensor's own frame index, so a frame the sensor
 * or the helper dropped shows up even though the relay never saw it.
 */

import type {
  DepthFrameMessage,
  EncodedImage,
  FrameTags,
  RelayEvent,
  RelayStats,
  SensorMeta,
} from '../../shared/sensorRelay'
import { type HelperLaunch, SensorHelper } from './helper'
import { DepthRecorder } from './recorder'

export type { RelayEvent, RelayStats }

export interface RelayOptions {
  launch: HelperLaunch
  /** Record every frame into this directory. */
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
  private recorder: Promise<DepthRecorder | null> = Promise.resolve(null)
  /** The recorder once created, for stats without waiting. */
  private recorderNow: DepthRecorder | null = null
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

  /** Stop the helper, finish the recording, and report once. Safe to call twice. */
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      if (this.timer) clearInterval(this.timer)
      await this.helper?.stop()
      const recorder = await this.recorder.catch(() => null)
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
    this.options.onEvent({ kind: 'meta', meta })
    const dir = this.options.recordDir
    if (!dir) return
    this.recorder = DepthRecorder.create(dir, meta).then(
      (recorder) => (this.recorderNow = recorder),
      (error: unknown) => {
        this.options.onEvent({
          kind: 'error',
          message: `Could not start recording: ${String(error)}`,
        })
        return null
      },
    )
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
    if (this.options.recordDir) {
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
