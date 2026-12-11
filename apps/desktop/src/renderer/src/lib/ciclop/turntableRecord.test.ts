import { describe, expect, it } from 'vitest'
import { turntableRecord } from './turntableRecord'

describe('turntableRecord', () => {
  it('keeps the angles in the order the frames were taken', () => {
    const angles = [0, 15, 30]
    const record = turntableRecord(angles, null)
    expect(record).toEqual({ version: 1, angles: [0, 15, 30], calibration: null })
    angles.push(45)
    expect(record.angles).toEqual([0, 15, 30])
  })
})
