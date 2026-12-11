/**
 * How much one observation of a voxel counts when it is fused. Two factors:
 *
 * - A per-pixel confidence from the sensor noise model: the inverse axial
 *   variance relative to a reading at 0.6 m facing the camera, and zero past
 *   the incidence cut-off (Nguyen et al. 2012). Near, square-on readings
 *   outweigh far or grazing ones.
 * - A band shape along the ray: full weight in front of the surface and just
 *   behind it, then a linear fall-off to zero at one truncation behind it,
 *   because a voxel behind a measured surface is only inferred (Bylow et al.
 *   2013 found decaying weights beat constant ones).
 */

import type { DepthImage } from '../camera/depthImage'
import type { Intrinsics } from '../camera/intrinsics'
import { axialSigma, MAX_INCIDENCE } from '../camera/noise'
import { computeNormals } from '../camera/normals'

export interface WeightModel {
  /** `constant` gives every voxel in the band full weight (KinectFusion). */
  kind: 'constant' | 'behindDecay'
  /** Distance behind the surface, metres, up to which weight stays full. */
  epsilon: number
  /** Weight pixels by the noise model; false gives every pixel 1. */
  noiseWeighted: boolean
  /** Readings at a larger incidence angle are not fused, radians. */
  maxIncidence: number
}

export const DEFAULT_WEIGHT_MODEL: WeightModel = {
  kind: 'behindDecay',
  epsilon: 0.002,
  noiseWeighted: true,
  maxIncidence: MAX_INCIDENCE,
}

const REFERENCE_SIGMA = axialSigma(0.6)

/**
 * Confidence of every pixel of `depth`, 0 where there is no reading or the
 * surface is too oblique. Pixels without a normal (a neighbour missing) are
 * weighted by depth alone.
 */
export function pixelConfidence(
  depth: DepthImage,
  k: Intrinsics,
  model: WeightModel,
): Float32Array {
  const out = new Float32Array(depth.data.length)
  if (!model.noiseWeighted) {
    for (let i = 0; i < out.length; i++) out[i] = depth.data[i] > 0 ? 1 : 0
    return out
  }
  const { incidence } = computeNormals(depth, k)
  for (let i = 0; i < out.length; i++) {
    const z = depth.data[i]
    if (z <= 0) continue
    const angle = incidence[i]
    if (angle > model.maxIncidence) continue
    const ratio = REFERENCE_SIGMA / axialSigma(z, Number.isNaN(angle) ? 0 : angle)
    out[i] = ratio * ratio
  }
  return out
}

/**
 * The weight of one observation with signed distance `sdf` (metres, positive
 * in front of the surface) from a pixel of confidence `confidence`.
 */
export function observationWeight(
  model: WeightModel,
  sdf: number,
  truncation: number,
  confidence: number,
): number {
  if (model.kind === 'behindDecay' && sdf < -model.epsilon) {
    const w = (truncation + sdf) / Math.max(1e-9, truncation - model.epsilon)
    return w <= 0 ? 0 : w * confidence
  }
  return confidence
}
