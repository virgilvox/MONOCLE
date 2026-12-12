import { describe, expect, it } from 'vitest'
import { DEFAULT_TRACK_GATE, gradeTrack, type GateMetrics } from './outcome'

const truncation = 0.04
const fine: GateMetrics = {
  residuals: 5000,
  inlierShare: 0.7,
  freeShare: 0.01,
  rms: 0.004,
  jump: 0.01,
  jumpAngle: 0.01,
  conditioning: 500,
}
const grade = (change: Partial<GateMetrics>, gate = DEFAULT_TRACK_GATE) =>
  gradeTrack({ ...fine, ...change }, gate, truncation)

describe('track grading', () => {
  it('grades a close, well-covered fit good', () => {
    expect(grade({})).toBe('good')
  })

  it('grades a weak fit poor', () => {
    expect(grade({ inlierShare: 0.2 })).toBe('poor')
    expect(grade({ rms: 0.4 * truncation })).toBe('poor')
    expect(grade({ freeShare: 0.15 })).toBe('poor')
    expect(grade({ conditioning: 5 }, { ...DEFAULT_TRACK_GATE, minConditioning: 10 })).toBe('poor')
  })

  it('refuses a fit that cannot be trusted', () => {
    expect(grade({ residuals: 100 })).toBe('failed')
    expect(grade({ inlierShare: 0.05 })).toBe('failed')
    expect(grade({ rms: 0.7 * truncation })).toBe('failed')
    expect(grade({ freeShare: 0.4 })).toBe('failed')
    expect(grade({ jump: 0.2 })).toBe('failed')
    expect(grade({ jumpAngle: 0.3 })).toBe('failed')
  })
})
