import { describe, expect, it } from 'vitest'
import type { Vec3 } from '../../math/mat4'
import { lookAt } from '../../testing/scenes'
import { cubeAround, voxelCount } from '../../volume/grid'
import {
  lookAtPoint,
  lookAtPoints,
  MIN_LOOKS,
  REBUILD_LIMITS,
  REBUILD_VOXEL_BUDGET,
  rebuildVolume,
  viewDepth,
} from './rebuildVolume'

/** The live object volume: 0.768 m at 3 mm round (0, 0, 1). */
const LIVE = cubeAround([0, 0, 1], 0.768, 256)

/** Looks spread over a 0.3 m object at (0, 0, 1). */
function objectLooks(count = 200): Vec3[] {
  return Array.from({ length: count }, (_, i) => {
    const t = (i / count) * Math.PI * 2
    return [0.15 * Math.cos(t), 0.15 * Math.sin(3 * t), 1 + 0.15 * Math.sin(t)]
  })
}

function bounds(grid: { origin: Vec3; voxelSize: number; dims: Vec3 }) {
  return [0, 1, 2].map((a) => [grid.origin[a], grid.origin[a] + grid.dims[a] * grid.voxelSize])
}

describe('rebuildVolume', () => {
  it('fits the looked-at object with a margin, finer than the live volume', () => {
    const { grid, truncation } = rebuildVolume({
      preset: 'object',
      live: LIVE,
      lookAt: objectLooks(),
    })
    const margin = REBUILD_LIMITS.object.margin
    for (const [lo, hi] of bounds(grid)) {
      expect(lo).toBeGreaterThan(-0.15 - margin - 0.01)
      expect(hi).toBeLessThan(1.15 + margin + 0.01)
      expect(hi - lo).toBeGreaterThan(0.3 + 2 * margin - 0.03)
    }
    expect(grid.voxelSize).toBeLessThan(LIVE.voxelSize / 1.5)
    expect(voxelCount(grid)).toBeLessThanOrEqual(REBUILD_VOXEL_BUDGET)
    expect(voxelCount(grid)).toBeGreaterThan(0.9 * REBUILD_VOXEL_BUDGET)
    expect(truncation).toBeCloseTo(Math.max(REBUILD_LIMITS.object.truncation, 5 * grid.voxelSize))
  })

  it('ignores a few stray looks', () => {
    const looks = objectLooks()
    looks.push([0.37, 0.37, 1.37], [-0.37, -0.37, 0.63])
    const { grid } = rebuildVolume({ preset: 'object', live: LIVE, lookAt: looks })
    const [x] = bounds(grid)
    expect(x[1]! - x[0]!).toBeLessThan(0.55)
  })

  it('stays inside the live volume', () => {
    const looks = objectLooks().map(([x, y, z]) => [x + 0.3, y, z] as Vec3)
    const { grid } = rebuildVolume({ preset: 'object', live: LIVE, lookAt: looks })
    const live = bounds(LIVE)
    bounds(grid).forEach(([lo, hi], a) => {
      expect(lo).toBeGreaterThanOrEqual(live[a]![0]! - 1e-9)
      expect(hi).toBeLessThanOrEqual(live[a]![1]! + 1e-9)
    })
  })

  it('falls back to the live volume with too few looks, or none inside it', () => {
    for (const lookAt of [
      objectLooks(MIN_LOOKS - 1),
      objectLooks().map(([x, y]) => [x, y, 5] as Vec3),
    ]) {
      const { grid } = rebuildVolume({ preset: 'object', live: LIVE, lookAt })
      expect(grid.origin).toEqual(LIVE.origin)
      expect(grid.voxelSize).toBeLessThanOrEqual(LIVE.voxelSize)
    }
  })

  it('never goes finer than the depth can tell', () => {
    const tiny = objectLooks().map(([x, y, z]) => [x * 0.01, y * 0.01, 1 + (z - 1) * 0.01] as Vec3)
    const { grid } = rebuildVolume({ preset: 'object', live: LIVE, lookAt: tiny, budget: 1e9 })
    expect(grid.voxelSize).toBe(REBUILD_LIMITS.object.finest)
  })
})

describe('look-at points', () => {
  it('puts the point down the optical axis', () => {
    const pose = lookAt([1, 0, 0], [1, 0, 2])
    const p = lookAtPoint(pose, 0.8)
    expect(p[0]).toBeCloseTo(1)
    expect(p[1]).toBeCloseTo(0)
    expect(p[2]).toBeCloseTo(0.8)
  })

  it('keeps only fused frames with a pose and a depth', () => {
    const pose = Array.from(lookAt([0, 0, 0], [0, 0, 1]))
    const points = lookAtPoints([
      { fused: true, pose, viewDepth: 1 },
      { fused: false, pose, viewDepth: 1 },
      { fused: true, pose: null, viewDepth: 1 },
      { fused: true, pose, viewDepth: null },
    ])
    expect(points).toHaveLength(1)
    expect(points[0]![2]).toBeCloseTo(1)
  })

  it('reads the middle of the view, or nothing when it is empty', () => {
    const width = 60
    const height = 30
    const raw = new Uint16Array(width * height).fill(900)
    expect(viewDepth(raw, width, height, 0.001, { min: 0.2, max: 3 })).toBeCloseTo(0.9)
    expect(viewDepth(raw, width, height, 0.001, { min: 0.2, max: 0.5 })).toBeNull()
  })
})
