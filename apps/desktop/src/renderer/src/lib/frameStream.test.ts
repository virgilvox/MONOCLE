import { describe, expect, it } from 'vitest'
import type { DepthFrameMessage } from '../../../shared/sensorRelay'
import { FrameStream } from './frameStream'

const meta = {
  name: 'Simulated',
  uri: 'fake://depth',
  width: 2,
  height: 1,
  k: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
}

function frame(index: number, hostTimeMs: number): DepthFrameMessage {
  return {
    index,
    deviceTimeUs: 0,
    hostTime: hostTimeMs / 1000,
    width: 2,
    height: 1,
    depth: Uint16Array.of(1, 2),
  }
}

describe('frame stream bookkeeping', () => {
  it('counts frames, the sensor numbers it missed, and the rate', () => {
    const stream = new FrameStream()
    expect(stream.take({ type: 'meta', meta }, 0)).toBeNull()
    let now = 10_000
    for (const index of [0, 1, 2, 5, 6]) {
      const f = stream.take({ type: 'frame', frame: frame(index, now - 2) }, now)
      expect(f?.index).toBe(index)
      now += 1000 / 30
    }
    const stats = stream.stats(now)
    expect(stats.meta).toEqual(meta)
    expect(stats.received).toBe(5)
    expect(stats.missed).toBe(2)
    expect(stats.fps).toBeCloseTo(30, 0)
    expect(stats.latencyMs).toEqual({ last: 2, mean: 2, max: 2 })
    expect(stats.ended).toBe(false)
  })

  it('reports the worst latency and the end of the stream', () => {
    const stream = new FrameStream()
    stream.take({ type: 'frame', frame: frame(0, 1000) }, 1001)
    stream.take({ type: 'frame', frame: frame(1, 1033) }, 1063)
    stream.take({ type: 'end' }, 2000)
    const stats = stream.stats(2000)
    expect(stats.latencyMs).toEqual({ last: 30, mean: 15.5, max: 30 })
    expect(stats.ended).toBe(true)
  })

  it('reads a stalled stream as zero frames per second', () => {
    const stream = new FrameStream()
    stream.take({ type: 'frame', frame: frame(0, 0) }, 0)
    stream.take({ type: 'frame', frame: frame(1, 33) }, 33)
    expect(stream.stats(5000).fps).toBe(0)
  })
})
