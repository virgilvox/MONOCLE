import { describe, expect, it } from 'vitest'
import { medianOfFrames } from './medianFrame'

const frames = (...rows: number[][]) => rows.map((row) => Uint16Array.from(row))

describe('medianOfFrames', () => {
  it('takes the middle reading of each pixel', () => {
    const out = medianOfFrames(frames([700, 10, 5], [702, 30, 1], [699, 20, 9]))
    expect(Array.from(out)).toEqual([700, 20, 5])
  })

  it('ignores a wild reading that a mean would follow', () => {
    const out = medianOfFrames(frames([700], [701], [699], [2400], [700]))
    expect(out[0]).toBe(700)
  })

  it('leaves a pixel empty when too few frames read it', () => {
    // Read in 2 of 5 frames: not more than half.
    const out = medianOfFrames(frames([0, 800], [0, 800], [0, 801], [650, 799], [652, 800]))
    expect(out[0]).toBe(0)
    expect(out[1]).toBe(800)
  })

  it('takes the median of the readings there are, rounding an even count', () => {
    const out = medianOfFrames(frames([0], [700], [703], [0]), 2)
    expect(out[0]).toBe(702)
  })

  it('refuses frames of different sizes and an impossible minimum', () => {
    expect(() => medianOfFrames([])).toThrow()
    expect(() => medianOfFrames(frames([1, 2], [1]))).toThrow(/differ/)
    expect(() => medianOfFrames(frames([1], [1]), 3)).toThrow(/minValid/)
  })
})
