import { describe, expect, it } from 'vitest'
import { inferenceReadout, RollingMedian } from './inferenceStats'

describe('RollingMedian', () => {
  it('tracks the median of the most recent window', () => {
    const median = new RollingMedian(3)
    expect(median.push(10)).toBe(10)
    expect(median.push(30)).toBe(20)
    expect(median.push(20)).toBe(20)
    // 10 falls out of the window: [30, 20, 100]
    expect(median.push(100)).toBe(30)
  })

  it('ignores one slow frame', () => {
    const median = new RollingMedian(5)
    for (const ms of [40, 41, 39, 400, 40]) median.push(ms)
    expect(median.value()).toBe(40)
  })

  it('is NaN when empty and after clear', () => {
    const median = new RollingMedian()
    expect(median.value()).toBeNaN()
    median.push(5)
    median.clear()
    expect(median.value()).toBeNaN()
  })
})

describe('inferenceReadout', () => {
  it('names the backend that actually ran and the rounded time', () => {
    expect(inferenceReadout('webgpu', 41.6)).toBe('GPU (WebGPU) 42 ms')
    expect(inferenceReadout('wasm', 310)).toBe('CPU (WebAssembly) 310 ms')
  })

  it('shows nothing until there is something true to show', () => {
    expect(inferenceReadout(null, 40)).toBeNull()
    expect(inferenceReadout('webgpu', null)).toBeNull()
    expect(inferenceReadout('webgpu', Number.NaN)).toBeNull()
  })
})
