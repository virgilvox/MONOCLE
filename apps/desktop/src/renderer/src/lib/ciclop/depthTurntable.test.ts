import { invertRigid, turntablePose } from '@monoclejs/fusion'
import { describe, expect, it } from 'vitest'
import type { CalibrationResult } from '../../workers/fusion/protocol'
import {
  axisOf,
  calibrationFits,
  calibrationProblem,
  depthAxisFrom,
  DEPTH_CROP,
  depthTurntableRecord,
} from './depthTurntable'
import { depthSweepStops } from './sequence'

const good: CalibrationResult = {
  axis: { axis: [0, -0.9, -0.43], point: [0, 0.1, 0.72], direction: 1 },
  rms: 0.0007,
  angleScale: 1.01,
  used: 9,
  skipped: [],
}
const sensor = {
  name: 'Astra Pro',
  uri: 'openni2://1',
  width: 640,
  height: 480,
  k: [
    [570, 0, 320],
    [0, 570, 240],
    [0, 0, 1],
  ],
}

describe('depth turntable calibration', () => {
  it('sweeps a board from -60 to +60 degrees', () => {
    expect(depthSweepStops().map((s) => s.angle)).toEqual([-60, -45, -30, -15, 0, 15, 30, 45, 60])
  })

  it('keeps a good calibration and says what is wrong with a bad one', () => {
    expect(calibrationProblem(good, 9)).toBeNull()
    expect(calibrationProblem({ ...good, used: 3, skipped: [45, 60] }, 9)).toMatch(/only 3 of 9/)
    expect(calibrationProblem({ ...good, angleScale: 0.9 }, 9)).toMatch(/13.5 degrees for every 15/)
    expect(calibrationProblem({ ...good, rms: 0.0062 }, 9)).toMatch(/6.2 mm/)
  })

  it('saves the axis with the sensor it was made with', () => {
    const saved = depthAxisFrom(good, sensor, new Date('2026-12-12T10:00:00Z'))
    expect(saved.sensor).toEqual({ name: 'Astra Pro', width: 640, height: 480 })
    expect(saved.calibratedAt).toBe('2026-12-12T10:00:00.000Z')
    expect(axisOf(saved)).toEqual(good.axis)
    expect(calibrationFits(saved, sensor)).toBe(true)
    expect(calibrationFits(saved, { ...sensor, width: 320, height: 240 })).toBe(false)
    expect(calibrationFits(saved, null)).toBe(false)
  })
})

describe('depthTurntableRecord', () => {
  it('records each stop with the camera pose the motor angle gives', () => {
    const grid = {
      origin: [0, 0, 0] as [number, number, number],
      voxelSize: 0.0015,
      dims: [8, 8, 8] as [number, number, number],
    }
    const stop = { degrees: 90, frames: [10, 11, 12, 13, 14], valid: 0.4, fused: true }
    const record = depthTurntableRecord(good.axis, DEPTH_CROP, grid, 'gpu', [stop])
    expect(record.version).toBe(1)
    expect(record.framesPerStop).toBe(5)
    const pose = turntablePose(good.axis, 90)
    const rows = record.stops[0]!.pose
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 4; c++) expect(rows[r]![c]).toBeCloseTo(pose[c * 4 + r]!, 12)
    // A rigid pose: its inverse exists and the bottom row is 0 0 0 1.
    expect(rows[3]).toEqual([0, 0, 0, 1])
    expect(invertRigid(pose)).toHaveLength(16)
  })
})
