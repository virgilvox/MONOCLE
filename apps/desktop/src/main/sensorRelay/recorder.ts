/**
 * Writes a depth recording as frames arrive: every frame, so the scan can be
 * rebuilt after capture with better poses or settings.
 *
 *   recording.json      sensor, start and end time, frame count
 *   frames.jsonl        one line per frame: file, sensor index, times, tags
 *   depth/000000.png    16-bit millimetres, one file per frame
 *
 * About 0.6 GB a minute of noisy 640x480 depth at 30 fps. Frames queue in memory
 * while the disk catches up; nothing is dropped.
 */

import { createWriteStream, type WriteStream } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { encodePng16 } from './png16'
import type {
  DepthFrameMessage,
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
}

const FORMAT = 'monocle-depth-recording'
const VERSION = 1

export class DepthRecorder {
  readonly dir: string
  private readonly sensor: SensorMeta
  private readonly startedAt = new Date().toISOString()
  private readonly lines: WriteStream
  private readonly queue: { frame: DepthFrameMessage; tags: FrameTags }[] = []
  private draining: Promise<void> | null = null
  private count = 0
  private peak = 0
  private failure: string | null = null
  private closed = false

  static async create(dir: string, sensor: SensorMeta): Promise<DepthRecorder> {
    await mkdir(join(dir, 'depth'), { recursive: true })
    const recorder = new DepthRecorder(dir, sensor)
    await recorder.writeManifest(null)
    return recorder
  }

  private constructor(dir: string, sensor: SensorMeta) {
    this.dir = dir
    this.sensor = sensor
    this.lines = createWriteStream(join(dir, 'frames.jsonl'), { flags: 'a' })
    this.lines.on('error', (error) => this.fail(error))
  }

  /** Queue a frame. The recorder keeps the array, so pass one nothing else will change. */
  write(frame: DepthFrameMessage, tags: FrameTags = {}): void {
    if (this.closed || this.failure) return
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
      ...(this.failure ? { error: this.failure } : {}),
    }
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
        const record: FrameRecord = {
          file,
          index: frame.index,
          hostTime: frame.hostTime,
          deviceTimeUs: frame.deviceTimeUs,
          ...tags,
        }
        this.lines.write(`${JSON.stringify(record)}\n`)
        this.count++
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

  private writeManifest(endedAt: string | null): Promise<void> {
    const manifest = {
      format: FORMAT,
      version: VERSION,
      sensor: this.sensor,
      depthUnit: 'millimetre',
      startedAt: this.startedAt,
      endedAt,
      frames: this.count,
    }
    return writeFile(join(this.dir, 'recording.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  }
}
