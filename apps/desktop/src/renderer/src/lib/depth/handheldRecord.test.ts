import { DEFAULT_DEPTH_INPUT } from '@monoclejs/fusion'
import { describe, expect, it } from 'vitest'
import type { HandheldScanResult } from '../../workers/fusion/protocol'
import { depthHandheldRecord, handheldSummary } from './handheldRecord'

/** Camera to scan frame: 2 cm along x, as the worker sends it (column-major). */
const MOVED = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.02, 0, 0, 1]

function scan(frames: HandheldScanResult['frames']): HandheldScanResult {
  return {
    preset: 'object',
    grid: { origin: [-0.384, -0.384, 0.416], voxelSize: 0.003, dims: [256, 256, 256] },
    truncation: 0.015,
    camera: { fx: 570, fy: 570, cx: 320, cy: 240, width: 640, height: 480 },
    depth: { ...DEFAULT_DEPTH_INPUT, maxDepth: 2 },
    engine: 'gpu',
    frames,
    skipped: 4,
  }
}

const FRAMES: HandheldScanResult['frames'] = [
  {
    frame: 10,
    hostTime: 100,
    status: 'first',
    fused: true,
    relocalised: false,
    colour: true,
    pose: MOVED,
    viewDepth: 0.9,
  },
  {
    frame: 11,
    hostTime: 100.5,
    status: 'failed',
    fused: false,
    relocalised: false,
    colour: true,
    pose: null,
    viewDepth: null,
  },
  {
    frame: 13,
    hostTime: 102,
    status: 'good',
    fused: true,
    relocalised: true,
    colour: false,
    pose: MOVED,
    viewDepth: 0.9,
  },
]

describe('depthHandheldRecord', () => {
  it('writes each pose as rows, the way the sidecar reads it', () => {
    const record = depthHandheldRecord(scan(FRAMES))
    expect(record.version).toBe(1)
    expect(record.preset).toBe('object')
    expect(record.skipped).toBe(4)
    expect(record.frames[0]!.pose).toEqual([
      [1, 0, 0, 0.02],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ])
    expect(record.frames[1]!.pose).toBeNull()
    expect(record.frames.map((f) => f.frame)).toEqual([10, 11, 13])
    expect(record.frames[2]!.relocalised).toBe(true)
  })

  it('survives JSON', () => {
    const record = depthHandheldRecord(scan(FRAMES))
    expect(JSON.parse(JSON.stringify(record))).toEqual(record)
  })
})

describe('handheldSummary', () => {
  it('totals the frames and the time they span', () => {
    expect(handheldSummary(scan(FRAMES))).toEqual({
      frames: 3,
      fused: 2,
      unplaced: 1,
      seconds: 2,
    })
  })

  it('is all zeros for a scan with no frames', () => {
    expect(handheldSummary(scan([]))).toEqual({ frames: 0, fused: 0, unplaced: 0, seconds: 0 })
  })
})
