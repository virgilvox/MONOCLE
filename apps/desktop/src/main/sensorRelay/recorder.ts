/**
 * Writes a depth recording as frames arrive: every frame, so the scan can be
 * rebuilt after capture with better poses or settings.
 *
 *   recording.json      sensor, start and end time, frame count
 *   frames.jsonl        one line per frame: file, sensor index, times, tags
 *   depth/000000.png    16-bit millimetres, one file per frame
 *   color/000000.jpg    the colour registered to it, when the sensor sent one
 *
 * About 0.6 GB a minute of noisy 640x480 depth at 30 fps. Frames queue in memory
 * while the disk catches up, up to MAX_QUEUE; past that the disk cannot keep
 * up at all, and new frames are dropped and counted rather than letting the
 * queue grow without bound. The cap also bounds how long closing takes, which
 * must finish inside the host's stop timeout.
 *
 * frames.jsonl is the truth: a line is written only after its PNG. The
 * manifest is rewritten as frames go in, so a recording cut off by a crash
 * still says roughly how far it got (and `endedAt: null` says it was cut off).
 */

import { createWriteStream, type WriteStream } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { encodePng16 } from './png16'
import type {
  DepthFrameMessage,
  EncodedImage,
  FrameTags,
  RecordingSummary,
  SensorMeta,
} from '../../shared/sensorRelay'

export type { FrameTags, RecordingSummary }

export interface FrameRecord extends FrameTags {
  file: string
  index: number
  hostTime: number
  deviceTimeUs: number
  /** The colour file, named as `convert.py` names it for public data. */
  color?: string
}

const FORMAT = 'monocle-depth-recording'
const VERSION = 1
/** Eight seconds of frames at 30 fps, about 150 MB of VGA depth. */
export const MAX_QUEUE = 240
/** Rewrite the manifest after this many frames. */
const MANIFEST_EVERY = 150

export class DepthRecorder {
  readonly dir: string
  private readonly sensor: SensorMeta
  private readonly startedAt = new Date().toISOString()
  private readonly queue: { frame: DepthFrameMessage; tags: FrameTags }[] = []
  private draining: Promise<void> | null = null
  private count = 0
  private dropped = 0
  private peak = 0
  private failure: string | null = null
  private closed = false

  /** Start a recording in `dir`. Refuses a folder that already holds one. */
  static async create(dir: string, sensor: SensorMeta): Promise<DepthRecorder> {
    await mkdir(join(dir, 'depth'), { recursive: true })
    const recorder = new DepthRecorder(dir, sensor)
    await recorder.writeManifest(null, 'wx')
    recorder.open()
    return recorder
  }

  private lines!: WriteStream
  /** The colour folder exists. */
  private colourDir = false

  private constructor(dir: string, sensor: SensorMeta) {
    this.dir = dir
    this.sensor = sensor
  }

  private open(): void {
    this.lines = createWriteStream(join(this.dir, 'frames.jsonl'), { flags: 'wx' })
    this.lines.on('error', (error) => this.fail(error))
  }

  /** Queue a frame. The recorder keeps the array, so pass one nothing else will change. */
  write(frame: DepthFrameMessage, tags: FrameTags = {}): void {
    if (this.closed || this.failure) return
    if (this.queue.length >= MAX_QUEUE) {
      this.dropped++
      return
    }
    this.queue.push({ frame, tags })
    this.peak = Math.max(this.peak, this.queue.length)
    if (!this.draining) this.draining = this.drain()
  }

  get written(): number {
    return this.count
  }

  get queued(): number {
    return this.queue.length
  }

  /** Frames left out because the queue was full. */
  get droppedFrames(): number {
    return this.dropped
  }

  /** The longest the queue has been: how far the disk fell behind. */
  get peakQueue(): number {
    return this.peak
  }

  get error(): string | null {
    return this.failure
  }

  /** Write what is queued, then close. */
  async close(): Promise<RecordingSummary> {
    this.closed = true
    while (this.draining) await this.draining
    await new Promise<void>((resolve) => this.lines.end(resolve))
    const endedAt = new Date().toISOString()
    await this.writeManifest(endedAt).catch((error: unknown) => this.fail(error))
    return {
      dir: this.dir,
      frames: this.count,
      startedAt: this.startedAt,
      endedAt,
      dropped: this.dropped,
      ...(this.failure ? { error: this.failure } : {}),
    }
  }

  /** Write a frame's colour beside its depth, under the same number. */
  private async writeColour(colour: EncodedImage): Promise<string> {
    if (!this.colourDir) {
      await mkdir(join(this.dir, 'color'), { recursive: true })
      this.colourDir = true
    }
    const ext = colour.type === 'image/png' ? 'png' : 'jpg'
    const file = `color/${String(this.count).padStart(6, '0')}.${ext}`
    await writeFile(join(this.dir, file), colour.data)
    return file
  }

  private async drain(): Promise<void> {
    try {
      while (this.queue.length && !this.failure) {
        const { frame, tags } = this.queue.shift()!
        const file = `depth/${String(this.count).padStart(6, '0')}.png`
        const png = await encodePng16({
          width: frame.width,
          height: frame.height,
          data: frame.depth,
        })
        await writeFile(join(this.dir, file), png)
        const color = frame.colour ? await this.writeColour(frame.colour) : undefined
        const record: FrameRecord = {
          file,
          index: frame.index,
          hostTime: frame.hostTime,
          deviceTimeUs: frame.deviceTimeUs,
          ...(color ? { color } : {}),
          ...tags,
        }
        this.lines.write(`${JSON.stringify(record)}\n`)
        this.count++
        if (this.count % MANIFEST_EVERY === 0) await this.writeManifest(null)
      }
    } catch (error) {
      this.fail(error)
    } finally {
      this.queue.length = 0
      this.draining = null
    }
  }

  private fail(error: unknown): void {
    this.failure ??= error instanceof Error ? error.message : String(error)
  }

  private writeManifest(endedAt: string | null, flag: 'w' | 'wx' = 'w'): Promise<void> {
    const manifest = {
      format: FORMAT,
      version: VERSION,
      sensor: this.sensor,
      depthUnit: 'millimetre',
      startedAt: this.startedAt,
      endedAt,
      frames: this.count,
      dropped: this.dropped,
    }
    return writeFile(join(this.dir, 'recording.json'), `${JSON.stringify(manifest, null, 2)}\n`, {
      flag,
    })
  }
}
