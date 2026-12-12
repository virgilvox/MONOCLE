/**
 * Settings of the GPU frame-to-model tracker. The defaults track a 640x480
 * structured-light camera at 320x240 and below, which is all the detail a
 * pose needs and a quarter of the work.
 */

import { DEFAULT_TRACK_GATE, type TrackGate } from '../../track/outcome'

export interface GpuTrackLevel {
  /** Levenberg-Marquardt iterations; the level stops early once steps get tiny. */
  iterations: number
  /** Solve rotation only (about the camera), as InfiniTAM does at coarse levels. */
  rotationOnly: boolean
  /** Fewest residuals for a step at this level. */
  minResiduals: number
}

export interface GpuTrackOptions {
  /** Halvings from the input frame to the finest tracking level. */
  inputHalvings: number
  /** Pyramid levels, finest first. */
  levels: GpuTrackLevel[]
  /** Ignore lookups this close (as a fraction of the truncation) to the band's edge. */
  bandLimit: number
  /** Cauchy's constant, in units of each residual's noise. */
  robustK: number
  /** Smallest noise any residual is scaled by, metres. */
  sigmaFloor: number
  /** ...raised to this many voxels, since the volume cannot place a surface finer. */
  sigmaFloorVoxels: number
  /** Scale residuals by the sensor's depth noise at their depth. */
  noiseWeighted: boolean
  /** Starting damping of each level. */
  lambda0: number
  /** A level stops once no step component exceeds this (metres or radians). */
  minStep: number
  /**
   * How far a frame may stray from the constant-velocity prediction before
   * the prior pushes back: one sigma in metres and radians. Motions the
   * depth constrains ignore it; motions it cannot see stay predicted.
   */
  prior: { translation: number; rotation: number }
  /**
   * Motions whose prior-whitened information is below this fraction of the
   * best-constrained motion's take no step (they follow the prediction).
   */
  degenerate: number
  /** Depth readings beyond this are not tracked, metres. */
  maxDepth: number
  /** Gradient lengths outside this range mark a lookup as unreliable. */
  gradient: { min: number; max: number }
  /** A lookup touching a voxel whose |normalised distance| reaches this is skipped. */
  saturation: number
  /** Halving keeps pixels within base + slope z^2 metres of a block's first. */
  halveStep: { base: number; slope: number }
  /** Bilateral filter at the finest level; range sigma is base + slope z^2. */
  bilateral: { radius: number; sigmaSpace: number; sigmaBase: number; sigmaSlope: number }
  /**
   * The colour term, used when frames come with a colour image registered to
   * the depth. `weight` scales its residuals against depth's (0 turns it
   * off); `sigma` is the image noise on a 0 to 1 brightness scale. A point
   * whose depth differs from the reference frame's by more than
   * base + slope z^2 metres is hidden there and skipped. The reference
   * moves on once the camera is `keyframe` metres or radians from it.
   */
  colour: {
    weight: number
    sigma: number
    occlusion: { base: number; slope: number }
    keyframe: { distance: number; angle: number }
    /** Scale the reference's brightness by the ratio of the frames' mean brightness. */
    exposure: boolean
  }
  gate: TrackGate
}

export const DEFAULT_GPU_TRACK_OPTIONS: GpuTrackOptions = {
  inputHalvings: 1,
  levels: [
    { iterations: 4, rotationOnly: false, minResiduals: 500 },
    { iterations: 6, rotationOnly: false, minResiduals: 150 },
    { iterations: 10, rotationOnly: false, minResiduals: 50 },
  ],
  bandLimit: 0.98,
  robustK: 3,
  sigmaFloor: 0.002,
  sigmaFloorVoxels: 0,
  noiseWeighted: true,
  lambda0: 0.1,
  minStep: 1e-5,
  prior: { translation: 0.02, rotation: 0.035 },
  degenerate: 0,
  maxDepth: 4,
  gradient: { min: 0.5, max: 3 },
  saturation: 0.99,
  halveStep: { base: 0.03, slope: 0.01 },
  bilateral: { radius: 2, sigmaSpace: 1.5, sigmaBase: 0.005, sigmaSlope: 0.005 },
  // Measured on ICL-NUIM and TUM RGB-D (docs/FUSION-PLAN.md, phase 5): weight
  // 0.3 against the previous frame fixes the bare-wall slide and stays within
  // a few millimetres of depth alone elsewhere. Keyframe references and a
  // whole-frame exposure gain both made things worse.
  colour: {
    weight: 0.3,
    sigma: 0.02,
    occlusion: { base: 0.02, slope: 0.02 },
    keyframe: { distance: 0, angle: 0 },
    exposure: false,
  },
  gate: DEFAULT_TRACK_GATE,
}
