/**
 * A truncated signed distance volume on the CPU: the reference the WebGPU
 * kernels are checked against, and the engine for tests and offline replays.
 *
 * Each voxel holds the signed distance to the nearest observed surface,
 * divided by the truncation distance so it runs from -1 (behind the surface)
 * to +1 (in front, or far in front), and a confidence weight. 0 weight means
 * never observed. Frames are merged by a weighted running average (Curless
 * and Levoy 1996), with the weight capped so old observations fade and the
 * volume can follow small changes.
 */

import type { DepthImage } from '../camera/depthImage'
import type { Intrinsics } from '../camera/intrinsics'
import { invertRigid, type Mat4 } from '../math/mat4'
import { type GridSpec, voxelCount } from './grid'
import {
  DEFAULT_WEIGHT_MODEL,
  observationWeight,
  pixelConfidence,
  type WeightModel,
} from './weights'

export interface IntegrateOptions {
  /** Truncation distance in metres. */
  truncation: number
  /** Cap on the accumulated weight. */
  maxWeight: number
  weightModel: WeightModel
  /**
   * How a voxel reads the depth image. `nearest` takes the pixel it projects
   * into (KinectFusion). `bilinear` interpolates the four pixels around the
   * projection when they agree within `bilinearAgreement` metres, and falls
   * back to nearest across an edge; on sloped surfaces this removes the
   * half-pixel rounding that otherwise biases the zero crossing.
   */
  depthLookup: 'nearest' | 'bilinear'
  bilinearAgreement: number
}

export const DEFAULT_INTEGRATE_OPTIONS: IntegrateOptions = {
  truncation: 0.01,
  maxWeight: 64,
  weightModel: DEFAULT_WEIGHT_MODEL,
  depthLookup: 'bilinear',
  bilinearAgreement: 0.02,
}

export class TsdfVolume {
  readonly grid: GridSpec
  readonly tsdf: Float32Array
  readonly weight: Float32Array

  constructor(grid: GridSpec) {
    this.grid = grid
    const n = voxelCount(grid)
    this.tsdf = new Float32Array(n).fill(1)
    this.weight = new Float32Array(n)
  }

  reset(): void {
    this.tsdf.fill(1)
    this.weight.fill(0)
  }

  /**
   * Fuse one depth image seen from `pose` (camera to world). The signed
   * distance is the projective one: measured depth minus the voxel's depth
   * along the camera axis. Voxels more than one truncation behind the
   * measured surface are left alone: the camera cannot see them.
   *
   * `confidence` is the per-pixel weight (see `pixelConfidence`); it is
   * computed here when not given.
   */
  integrate(
    depth: DepthImage,
    k: Intrinsics,
    pose: Mat4,
    options: IntegrateOptions,
    confidence: Float32Array = pixelConfidence(depth, k, options.weightModel),
  ): number {
    const { grid, tsdf, weight } = this
    const [nx, ny, nz] = grid.dims
    const s = grid.voxelSize
    const camFromWorld = invertRigid(pose)
    const m = camFromWorld
    const { truncation, maxWeight, weightModel } = options
    const invTrunc = 1 / truncation
    let updated = 0
    for (let kz = 0; kz < nz; kz++) {
      const wz = grid.origin[2] + (kz + 0.5) * s
      for (let jy = 0; jy < ny; jy++) {
        const wy = grid.origin[1] + (jy + 0.5) * s
        // Camera-space point of voxel (0, jy, kz); step along x by column 0 * s.
        const wx0 = grid.origin[0] + 0.5 * s
        let px = m[0] * wx0 + m[4] * wy + m[8] * wz + m[12]
        let py = m[1] * wx0 + m[5] * wy + m[9] * wz + m[13]
        let pz = m[2] * wx0 + m[6] * wy + m[10] * wz + m[14]
        const sx = m[0] * s
        const sy = m[1] * s
        const sz = m[2] * s
        let index = (kz * ny + jy) * nx
        for (let ix = 0; ix < nx; ix++, index++, px += sx, py += sy, pz += sz) {
          if (pz <= 1e-6) continue
          const x = (k.fx * px) / pz + k.cx
          const y = (k.fy * py) / pz + k.cy
          const u = Math.round(x)
          const v = Math.round(y)
          if (u < 0 || v < 0 || u >= depth.width || v >= depth.height) continue
          const c = confidence[v * depth.width + u]
          if (c <= 0) continue
          const measured = readDepth(depth, x, y, options)
          if (measured <= 0) continue
          const sdf = measured - pz
          if (sdf < -truncation) continue
          const w = observationWeight(weightModel, sdf, truncation, c)
          if (w <= 0) continue
          const value = Math.min(1, sdf * invTrunc)
          const old = weight[index]
          const total = old + w
          tsdf[index] = (tsdf[index] * old + value * w) / total
          weight[index] = Math.min(total, maxWeight)
          updated++
        }
      }
    }
    return updated
  }
}

/** Depth at sub-pixel (x, y), pixel centres at integers; 0 when there is none. */
export function readDepth(
  depth: DepthImage,
  x: number,
  y: number,
  options: Pick<IntegrateOptions, 'depthLookup' | 'bilinearAgreement'>,
): number {
  const { width, height, data } = depth
  const u = Math.round(x)
  const v = Math.round(y)
  if (u < 0 || v < 0 || u >= width || v >= height) return 0
  const nearest = data[v * width + u]
  if (options.depthLookup === 'nearest' || nearest <= 0) return nearest
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  if (x0 < 0 || y0 < 0 || x0 + 1 >= width || y0 + 1 >= height) return nearest
  const i = y0 * width + x0
  const d00 = data[i]
  const d10 = data[i + 1]
  const d01 = data[i + width]
  const d11 = data[i + width + 1]
  const lo = Math.min(d00, d10, d01, d11)
  const hi = Math.max(d00, d10, d01, d11)
  if (lo <= 0 || hi - lo > options.bilinearAgreement) return nearest
  const fx = x - x0
  const fy = y - y0
  const top = d00 + fx * (d10 - d00)
  const bottom = d01 + fx * (d11 - d01)
  return top + fy * (bottom - top)
}
