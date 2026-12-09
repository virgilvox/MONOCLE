import { describe, expect, it } from 'vitest'
import {
  meanAbsDiff,
  medianSample,
  MIN_OBJECT_FRACTION,
  MIN_TURN_CHANGE,
  objectFraction,
  toGray,
  turnChange,
} from './frameChange'

const SIZE = 100

/** A flat gray scene with `paint` applied to some pixel indices. */
function sample(paint: Record<number, number> = {}, base = 100): Float32Array {
  const out = new Float32Array(SIZE).fill(base)
  for (const [index, value] of Object.entries(paint)) out[Number(index)] = value
  return out
}

/** Pixels `from` to `to - 1` set to `value`. */
function span(from: number, to: number, value: number): Record<number, number> {
  const paint: Record<number, number> = {}
  for (let i = from; i < to; i += 1) paint[i] = value
  return paint
}

describe('frameChange', () => {
  it('converts RGBA to luma', () => {
    const gray = toGray([255, 255, 255, 255, 255, 0, 0, 255], new Float32Array(2))
    expect(gray[0]).toBeCloseTo(255)
    expect(gray[1]).toBeCloseTo(0.299 * 255)
  })

  it('averages the whole-frame change', () => {
    expect(meanAbsDiff(sample(), sample(span(0, 10, 150)))).toBeCloseTo(5)
  })

  it('sees no object in the empty scene, even with sensor noise', () => {
    const empty = sample()
    expect(objectFraction(sample({ 3: 104, 7: 95 }), empty)).toBe(0)
    expect(objectFraction(sample(span(0, 10, 30)), empty)).toBeCloseTo(0.1)
    expect(MIN_OBJECT_FRACTION).toBeLessThan(0.1)
  })

  it('measures a turn as the changed share of the object, not the frame', () => {
    const empty = sample()
    // An object over 10% of the frame. Half its pixels change as it turns:
    // the whole-frame mean barely moves, the turn measure reads one half.
    const before = sample({ ...span(0, 5, 30), ...span(5, 10, 60) })
    const after = sample({ ...span(0, 5, 60), ...span(5, 10, 60) })
    expect(meanAbsDiff(before, after)).toBeLessThan(3.5)
    expect(turnChange(after, before, empty)).toBeCloseTo(0.5)
    expect(turnChange(after, before, empty)).toBeGreaterThan(MIN_TURN_CHANGE)
  })

  it('counts where the object left as part of its region', () => {
    const empty = sample()
    const before = sample(span(0, 10, 30))
    const after = sample(span(5, 15, 30)) // slid half its width
    // Region is pixels 0 to 14; changed are 0 to 4 (uncovered) and 10 to 14.
    expect(turnChange(after, before, empty)).toBeCloseTo(10 / 15)
  })

  it('reads no turn with nothing in view', () => {
    expect(turnChange(sample(), sample(), sample())).toBe(0)
  })

  it('drops a hand that passed through one empty-scene frame', () => {
    const median = medianSample([sample(), sample(span(0, 20, 250)), sample()])
    expect(Array.from(median)).toEqual(Array.from(sample()))
    expect(medianSample([sample({}, 10), sample({}, 20)])[0]).toBe(15)
    expect(() => medianSample([])).toThrow()
  })
})
