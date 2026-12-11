/**
 * Bookkeeping for depth frames arriving on the relay's port: which frames
 * were missed (from the sensor's own numbering), the rate, and how long each
 * took from the sensor helper to here. Pure, so the fusion worker stays a
 * thin adapter and this is tested directly.
 */

import type { DepthFrameMessage, FramePortMessage, SensorMeta } from '../../../shared/sensorRelay'

export interface FrameStreamStats {
  meta: SensorMeta | null
  received: number
  /** Frames numbered by the sensor that never arrived here. */
  missed: number
  /** Frames per second over the last second or so. */
  fps: number
  /** Helper read to arrival here, milliseconds: last, mean and worst. */
  latencyMs: { last: number; mean: number; max: number }
  ended: boolean
}

const RATE_WINDOW_MS = 1000

export class FrameStream {
  private meta: SensorMeta | null = null
  private received = 0
  private missed = 0
  private lastIndex: number | null = null
  private arrivals: number[] = []
  private latencyLast = 0
  private latencySum = 0
  private latencyMax = 0
  private ended = false

  /** Take one port message; returns the frame when it carried one. */
  take(message: FramePortMessage, nowMs: number): DepthFrameMessage | null {
    if (message.type === 'meta') {
      this.meta = message.meta
      return null
    }
    if (message.type === 'end') {
      this.ended = true
      return null
    }
    const frame = message.frame
    this.received++
    if (this.lastIndex !== null && frame.index > this.lastIndex + 1) {
      this.missed += frame.index - this.lastIndex - 1
    }
    this.lastIndex = frame.index
    this.arrivals.push(nowMs)
    while (this.arrivals.length && this.arrivals[0]! < nowMs - RATE_WINDOW_MS) this.arrivals.shift()
    const latency = Math.max(0, nowMs - frame.hostTime * 1000)
    this.latencyLast = latency
    this.latencySum += latency
    this.latencyMax = Math.max(this.latencyMax, latency)
    return frame
  }

  stats(nowMs: number): FrameStreamStats {
    const recent = this.arrivals.filter((t) => t >= nowMs - RATE_WINDOW_MS)
    const span = recent.length > 1 ? recent[recent.length - 1]! - recent[0]! : 0
    return {
      meta: this.meta,
      received: this.received,
      missed: this.missed,
      fps: span > 0 ? Math.round(((recent.length - 1) / span) * 10_000) / 10 : 0,
      latencyMs: {
        last: round(this.latencyLast),
        mean: round(this.received ? this.latencySum / this.received : 0),
        max: round(this.latencyMax),
      },
      ended: this.ended,
    }
  }
}

function round(ms: number): number {
  return Math.round(ms * 10) / 10
}
