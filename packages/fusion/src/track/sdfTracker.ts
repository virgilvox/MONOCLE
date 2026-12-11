/**
 * Camera tracking against the fused volume itself (Bylow et al., RSS 2013;
 * Canelhas et al., IROS 2013).
 *
 * Every depth pixel is lifted to 3D, moved into the volume by the current
 * pose guess, and looked up in the TSDF. A point on the true surface reads 0,
 * so the pose is the one that drives every looked-up distance to zero:
 *
 *   E(T) = sum_i rho( D(T * p_i) )
 *
 * minimised by Gauss-Newton with left updates T <- exp(xi) T. For the moved
 * point q = T p the Jacobian of D(q) with respect to xi = (v, w) is
 * [grad D(q), q x grad D(q)]. No model image is rendered and no point pairs
 * are formed: the volume is the model and its gradient gives the direction.
 *
 * The tracker works coarse to fine over a depth pyramid. A motion model can
 * restrict the update to a subspace, such as one rotation about a turntable
 * axis.
 */

import type { DepthImage } from '../camera/depthImage'
import { atLevel, type Intrinsics } from '../camera/intrinsics'
import { applyTwist } from '../math/se3'
import type { Mat4 } from '../math/mat4'
import {
  COUNT_OFFSET,
  NormalEquations,
  smallestEigenvalue,
  solveStep,
  unpackHessian,
} from '../math/normalEquations'
import { sampleSdf } from '../volume/sampling'
import type { TsdfVolume } from '../volume/tsdfVolume'
import { projectToSubspace, type MotionModel, subspaceBasis, liftStep } from './motion'
import { robustWeight, type RobustLoss } from './robust'

export interface TrackOptions {
  /** Gauss-Newton iterations per pyramid level, finest level first. */
  iterations: number[]
  /** The volume's truncation distance, metres. */
  truncation: number
  robust: RobustLoss
  /** Levenberg-Marquardt damping on the diagonal. */
  damping: number
  /** Stop a level once a step moves less than this (radians and metres). */
  minRotationStep: number
  minTranslationStep: number
  /** Ignore lookups whose normalised distance is this close to +-1 (no gradient there). */
  bandLimit: number
  motion: MotionModel
}

export const DEFAULT_TRACK_OPTIONS: TrackOptions = {
  iterations: [6, 6, 10],
  truncation: 0.01,
  // Cauchy cuts silhouette outliers that Huber only scales down; on the
  // synthetic scenes it halves the per-frame error at 2 mm voxels.
  robust: { kind: 'cauchy', scale: 0.002 },
  damping: 1e-4,
  minRotationStep: 1e-5,
  minTranslationStep: 1e-5,
  bandLimit: 0.98,
  motion: { kind: 'free' },
}

export interface TrackResult {
  pose: Mat4
  /** Residuals counted in the last iteration at the finest level. */
  residuals: number
  /** Pixels with a reading at the finest level. */
  validPixels: number
  /** Root of the weighted mean squared residual, metres. */
  rms: number
  /**
   * Smallest eigenvalue of the normalised Gauss-Newton matrix, in the
   * motion model's parameters: near 0 means some motion is unconstrained
   * (a flat wall, a featureless cylinder).
   */
  conditioning: number
  iterations: number
  /** False when a solve failed (too few residuals, degenerate geometry). */
  solved: boolean
}

/** Sum the normal equations for every pixel of `depth` at pose `pose`. */
export function accumulate(
  volume: TsdfVolume,
  depth: DepthImage,
  k: Intrinsics,
  pose: Mat4,
  options: Pick<TrackOptions, 'truncation' | 'robust' | 'bandLimit'>,
  out: NormalEquations,
): void {
  out.reset()
  const { grid, tsdf, weight } = volume
  const band = options.bandLimit * options.truncation
  const m = pose
  const jac = new Float64Array(6)
  for (let v = 0; v < depth.height; v++) {
    for (let u = 0; u < depth.width; u++) {
      const z = depth.data[v * depth.width + u]
      if (z <= 0) continue
      const cx = ((u - k.cx) * z) / k.fx
      const cy = ((v - k.cy) * z) / k.fy
      const qx = m[0] * cx + m[4] * cy + m[8] * z + m[12]
      const qy = m[1] * cx + m[5] * cy + m[9] * z + m[13]
      const qz = m[2] * cx + m[6] * cy + m[10] * z + m[14]
      const sample = sampleSdf(grid, tsdf, weight, options.truncation, qx, qy, qz)
      if (!sample) continue
      const r = sample.distance
      if (Math.abs(r) >= band) continue
      const [gx, gy, gz] = sample.gradient
      jac[0] = gx
      jac[1] = gy
      jac[2] = gz
      jac[3] = qy * gz - qz * gy
      jac[4] = qz * gx - qx * gz
      jac[5] = qx * gy - qy * gx
      out.add(jac, r, robustWeight(options.robust, r))
    }
  }
}

/**
 * Align `pyramid` (finest first) to the volume, starting from `initial`
 * (camera to world). `k` is the finest level's pinhole.
 */
export function trackSdf(
  volume: TsdfVolume,
  pyramid: DepthImage[],
  k: Intrinsics,
  initial: Mat4,
  options: TrackOptions = DEFAULT_TRACK_OPTIONS,
): TrackResult {
  const ne = new NormalEquations()
  const basis = subspaceBasis(options.motion)
  let pose = initial
  let iterations = 0
  let solved = true
  for (let level = pyramid.length - 1; level >= 0; level--) {
    const depth = pyramid[level]
    const kl = atLevel(k, level)
    const steps = options.iterations[level] ?? 0
    for (let it = 0; it < steps; it++) {
      accumulate(volume, depth, kl, pose, options, ne)
      iterations++
      const reduced = projectToSubspace(ne.packed, basis)
      const step = solveStep(reduced, basis.length, options.damping)
      if (!step) {
        solved = false
        break
      }
      const xi = liftStep(step, basis)
      pose = applyTwist(xi, pose)
      const rot = Math.hypot(xi[3], xi[4], xi[5])
      const trans = Math.hypot(xi[0], xi[1], xi[2])
      if (rot < options.minRotationStep && trans < options.minTranslationStep) break
    }
  }

  // Score the final pose at the finest level.
  accumulate(volume, pyramid[0], k, pose, options, ne)
  const count = ne.packed[COUNT_OFFSET]
  const reduced = projectToSubspace(ne.packed, basis)
  const n = basis.length
  const h = unpackHessian(reduced, n)
  for (let i = 0; i < h.length; i++) h[i] /= Math.max(1, count)
  let validPixels = 0
  for (let i = 0; i < pyramid[0].data.length; i++) if (pyramid[0].data[i] > 0) validPixels++
  return {
    pose,
    residuals: count,
    validPixels,
    rms: count > 0 ? Math.sqrt(ne.cost / count) : Infinity,
    conditioning: count > 0 ? smallestEigenvalue(h, n) : 0,
    iterations,
    solved,
  }
}
