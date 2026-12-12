/**
 * What one tracked frame reports, whichever engine tracked it. The handheld
 * session decides what to fuse, when tracking is lost and when to
 * relocalise from these numbers alone.
 */

import type { Mat4 } from '../math/mat4'

/**
 * - `good`: fuse it.
 * - `poor`: keep the pose, do not fuse (too little overlap, a weak fit, or
 *   geometry that leaves a motion unconstrained).
 * - `failed`: the pose cannot be trusted (too few residuals, a jump far from
 *   the prediction, a fit that sits in the model's free space).
 */
export type TrackStatus = 'good' | 'poor' | 'failed'

export interface TrackOutcome {
  /** Camera to world. */
  pose: Mat4
  status: TrackStatus
  /** Whether the frame went into the volume. */
  fused: boolean
  /**
   * Residuals over `depthPixels`: how much of the view inside the volume
   * found the model.
   */
  inlierShare: number
  /** Pixels that land where the model has observed empty space, over `depthPixels`. */
  freeShare: number
  /** Root mean square distance of the residuals, metres. */
  rms: number
  /** Distance from the starting pose, metres. */
  jump: number
  /** Rotation away from the starting pose, radians. */
  jumpAngle: number
  /**
   * The weakest motion's data information over the motion prior's (the
   * smallest eigenvalue of the prior-whitened Gauss-Newton matrix). Under
   * about 1 the depth constrains that motion less than the prediction does,
   * as when the camera faces a bare wall.
   */
  conditioning: number
  residuals: number
  /**
   * Pixels with depth whose point lands inside the volume. What lies beyond
   * it (the room behind an object) cannot find the model and is not counted.
   */
  depthPixels: number
  iterations: number
  /** Eigenvalues of the prior-whitened Gauss-Newton matrix, unsorted. */
  eigenvalues: number[]
}

/** Thresholds that grade a tracked frame. Distances are fractions of the truncation. */
export interface TrackGate {
  goodShare: number
  failShare: number
  goodRms: number
  failRms: number
  maxFree: number
  failFree: number
  /** Metres from the prediction before the pose is refused. */
  maxJump: number
  /** Radians from the prediction before the pose is refused. */
  maxJumpAngle: number
  /** Below this conditioning a frame is only `poor`. */
  minConditioning: number
  /** Fewest residuals at the finest level. */
  minResiduals: number
}

export const DEFAULT_TRACK_GATE: TrackGate = {
  goodShare: 0.25,
  failShare: 0.08,
  goodRms: 0.35,
  failRms: 0.6,
  maxFree: 0.1,
  failFree: 0.3,
  maxJump: 0.1,
  maxJumpAngle: (10 * Math.PI) / 180,
  minConditioning: 0,
  minResiduals: 500,
}

export interface GateMetrics {
  residuals: number
  inlierShare: number
  freeShare: number
  rms: number
  jump: number
  jumpAngle: number
  conditioning: number
}

/** The grade the GPU's finish pass gives, for engines that grade on the CPU. */
export function gradeTrack(m: GateMetrics, gate: TrackGate, truncation: number): TrackStatus {
  if (
    m.residuals < gate.minResiduals ||
    m.inlierShare < gate.failShare ||
    m.rms > gate.failRms * truncation ||
    m.freeShare > gate.failFree ||
    m.jump > gate.maxJump ||
    m.jumpAngle > gate.maxJumpAngle
  ) {
    return 'failed'
  }
  if (
    m.inlierShare < gate.goodShare ||
    m.rms > gate.goodRms * truncation ||
    m.freeShare > gate.maxFree ||
    m.conditioning < gate.minConditioning
  ) {
    return 'poor'
  }
  return 'good'
}
