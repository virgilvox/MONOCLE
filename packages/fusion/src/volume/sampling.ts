/**
 * Reading the volume between voxel centres: trilinear interpolation of the
 * signed distance and its gradient. A sample is valid only when all eight
 * surrounding voxels have been observed; one unobserved corner would pull the
 * value toward the +1 the volume starts with.
 */

import type { GridSpec } from './grid'

export interface SdfSample {
  /** Signed distance in metres (normalised value times truncation). */
  distance: number
  /** Gradient of the distance, metres per metre, in world axes. */
  gradient: [number, number, number]
  /** The smallest weight of the eight corners. */
  minWeight: number
}

/**
 * Sample at world point (x, y, z), or null when the point is outside the
 * grid's interpolable interior or touches an unobserved voxel. The gradient
 * is the analytic derivative of the trilinear interpolant.
 */
export function sampleSdf(
  grid: GridSpec,
  tsdf: Float32Array,
  weight: Float32Array,
  truncation: number,
  x: number,
  y: number,
  z: number,
): SdfSample | null {
  const s = grid.voxelSize
  const gx = (x - grid.origin[0]) / s - 0.5
  const gy = (y - grid.origin[1]) / s - 0.5
  const gz = (z - grid.origin[2]) / s - 0.5
  const [nx, ny, nz] = grid.dims
  const i = Math.floor(gx)
  const j = Math.floor(gy)
  const k = Math.floor(gz)
  if (i < 0 || j < 0 || k < 0 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return null
  const fx = gx - i
  const fy = gy - j
  const fz = gz - k
  const base = (k * ny + j) * nx + i
  const sy = nx
  const sz = nx * ny
  const idx = [
    base,
    base + 1,
    base + sy,
    base + sy + 1,
    base + sz,
    base + sz + 1,
    base + sz + sy,
    base + sz + sy + 1,
  ]
  let minWeight = Infinity
  for (const n of idx) minWeight = Math.min(minWeight, weight[n])
  if (minWeight <= 0) return null
  const c000 = tsdf[idx[0]]
  const c100 = tsdf[idx[1]]
  const c010 = tsdf[idx[2]]
  const c110 = tsdf[idx[3]]
  const c001 = tsdf[idx[4]]
  const c101 = tsdf[idx[5]]
  const c011 = tsdf[idx[6]]
  const c111 = tsdf[idx[7]]
  // Interpolate along x, then y, then z, keeping the pieces the gradient needs.
  const c00 = c000 + fx * (c100 - c000)
  const c10 = c010 + fx * (c110 - c010)
  const c01 = c001 + fx * (c101 - c001)
  const c11 = c011 + fx * (c111 - c011)
  const c0 = c00 + fy * (c10 - c00)
  const c1 = c01 + fy * (c11 - c01)
  const value = c0 + fz * (c1 - c0)

  const dx0 = (1 - fy) * (c100 - c000) + fy * (c110 - c010)
  const dx1 = (1 - fy) * (c101 - c001) + fy * (c111 - c011)
  const ddx = (1 - fz) * dx0 + fz * dx1
  const ddy = (1 - fz) * (c10 - c00) + fz * (c11 - c01)
  const ddz = c1 - c0
  const scale = truncation / s
  return {
    distance: value * truncation,
    gradient: [ddx * scale, ddy * scale, ddz * scale],
    minWeight,
  }
}
