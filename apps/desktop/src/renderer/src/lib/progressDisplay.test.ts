import { describe, expect, it } from 'vitest'
import { displayPercent, stageLabel } from './progressDisplay'

describe('displayPercent', () => {
  it('never shows 100 while the run is still going', () => {
    expect(displayPercent(1, true)).toBe(99)
    expect(displayPercent(0.996, true)).toBe(99)
  })

  it('shows 100 once the run has returned', () => {
    expect(displayPercent(1, false)).toBe(100)
  })

  it('rounds down, so a bar never reads ahead of the work', () => {
    expect(displayPercent(0.459, true)).toBe(45)
  })

  it('treats a missing or broken ratio as zero and clamps the rest', () => {
    expect(displayPercent(null, true)).toBe(0)
    expect(displayPercent(Number.NaN, true)).toBe(0)
    expect(displayPercent(-1, true)).toBe(0)
    expect(displayPercent(3, false)).toBe(100)
  })
})

describe('stageLabel', () => {
  it('names the sidecar stages in plain words', () => {
    expect(stageLabel('infer')).toBe('Depth model')
    expect(stageLabel('calibrate')).toBe('Calibrating')
    expect(stageLabel('write')).toBe('Saving files')
  })

  it('passes an unknown stage through and names a missing one', () => {
    expect(stageLabel('denoise')).toBe('denoise')
    expect(stageLabel(null)).toBe('Working')
  })
})
