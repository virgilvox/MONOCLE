/**
 * Byte layouts of the tracking kernels' uniforms and state, matching the
 * WGSL structs in `wgsl/trackCommon.ts` and `wgsl/trackPyramid.ts`.
 */

import type { Intrinsics } from '../../camera/intrinsics'
import { orthonormalised, type Mat4 } from '../../math/mat4'
import type { TrackGate, TrackOutcome, TrackStatus } from '../../track/outcome'
import type { GpuTrackLevel, GpuTrackOptions } from './options'

/** struct Level: 24 four-byte fields. */
export const LEVEL_BYTES = 96

export interface LevelSetup {
  k: Intrinsics
  level: GpuTrackLevel
  truncation: number
  voxelSize: number
  /** Workgroups the accumulate pass runs at this level. */
  groups: number
  /** 0 starts a pyramid level, 1 readies the final scoring pass. */
  mode: 0 | 1
}

export function packLevel(setup: LevelSetup, options: GpuTrackOptions): ArrayBuffer {
  const buffer = new ArrayBuffer(LEVEL_BYTES)
  const f = new Float32Array(buffer)
  const u = new Uint32Array(buffer)
  const { k, level, truncation } = setup
  f[0] = k.fx
  f[1] = k.fy
  f[2] = k.cx
  f[3] = k.cy
  u[4] = k.width
  u[5] = k.height
  u[6] = level.rotationOnly ? 1 : 0
  u[7] = level.minResiduals
  f[8] = truncation
  f[9] = options.bandLimit * truncation
  f[10] = options.robustK
  f[11] = Math.max(options.sigmaFloor, setup.voxelSize * options.sigmaFloorVoxels)
  f[12] = options.lambda0
  f[13] = options.minStep
  f[14] = 1 / (options.prior.translation * options.prior.translation)
  u[15] = options.noiseWeighted ? 1 : 0
  f[16] = options.maxDepth
  f[17] = options.gradient.min
  f[18] = options.gradient.max
  u[19] = setup.groups
  u[20] = setup.mode
  f[21] = 1 / (options.prior.rotation * options.prior.rotation)
  f[22] = options.degenerate
  f[23] = options.saturation
  return buffer
}

/** struct Gate: twelve four-byte fields. */
export const GATE_BYTES = 48

export function packGate(gate: TrackGate, truncation: number): ArrayBuffer {
  const buffer = new ArrayBuffer(GATE_BYTES)
  const f = new Float32Array(buffer)
  const u = new Uint32Array(buffer)
  f[0] = gate.goodShare
  f[1] = gate.failShare
  f[2] = gate.goodRms * truncation
  f[3] = gate.failRms * truncation
  f[4] = gate.maxFree
  f[5] = gate.failFree
  f[6] = gate.maxJump
  f[7] = gate.maxJumpAngle
  f[8] = gate.minConditioning
  u[9] = gate.minResiduals
  return buffer
}

export const HALVE_BYTES = 16

export function packHalve(width: number, height: number, base: number, slope: number): ArrayBuffer {
  const buffer = new ArrayBuffer(HALVE_BYTES)
  const u = new Uint32Array(buffer)
  const f = new Float32Array(buffer)
  u[0] = width
  u[1] = height
  f[2] = base
  f[3] = slope
  return buffer
}

export const BILATERAL_BYTES = 32

export function packBilateral(
  width: number,
  height: number,
  b: GpuTrackOptions['bilateral'],
): ArrayBuffer {
  const buffer = new ArrayBuffer(BILATERAL_BYTES)
  const u = new Uint32Array(buffer)
  const i = new Int32Array(buffer)
  const f = new Float32Array(buffer)
  u[0] = width
  u[1] = height
  i[2] = b.radius
  f[3] = b.sigmaSpace
  f[4] = b.sigmaBase
  f[5] = b.sigmaSlope
  return buffer
}

/** struct ImageLevel: eight four-byte fields. */
export const IMAGE_LEVEL_BYTES = 32

export function packImageLevel(
  source: { width: number; height: number },
  factor: number,
  level: { width: number; height: number },
): ArrayBuffer {
  const u = new Uint32Array(IMAGE_LEVEL_BYTES / 4)
  u[0] = source.width
  u[1] = source.height
  u[2] = factor
  u[4] = level.width
  u[5] = level.height
  return u.buffer
}

/** struct Photo: a matrix and eight four-byte fields. */
export const PHOTO_BYTES = 96

/**
 * The colour term for one frame: off when there is no reference, otherwise
 * the reference camera (world to reference) and the exposure gain that
 * maps the reference's brightness to this frame's.
 */
export function packPhoto(
  reference: { fromWorld: Mat4; gain: number } | null,
  colour: GpuTrackOptions['colour'],
): ArrayBuffer {
  const buffer = new ArrayBuffer(PHOTO_BYTES)
  const f = new Float32Array(buffer)
  const u = new Uint32Array(buffer)
  if (reference) f.set(reference.fromWorld, 0)
  f[16] = colour.sigma
  f[17] = colour.weight
  u[18] = reference && colour.weight > 0 ? 1 : 0
  f[19] = reference?.gain ?? 1
  f[20] = colour.occlusion.base
  f[21] = colour.occlusion.slope
  return buffer
}

/**
 * Mean brightness (0 to 1) of an RGBA frame, from every 4th pixel of every
 * 4th row; the ratio of two frames' means is the colour term's gain.
 */
export function meanBrightness(rgba: ArrayLike<number>, width: number, height: number): number {
  let sum = 0
  let n = 0
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      const i = (y * width + x) * 4
      sum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]
      n++
    }
  }
  return n ? sum / n / 255 : 0
}

/**
 * struct TrackState, in floats: pose 0, best 16, initial 32, centre 48,
 * bestCost 51, lambda 52, hasBest 53, converged 54, iterations 55, status 56,
 * fuse 57, allowFuse 58, spare 59, eig 60, bestSums 68, finalSums 100,
 * metrics 132. 140 floats.
 */
export const STATE_BYTES = 560
/** The head the host writes before each frame: everything up to `eig`. */
export const STATE_HEAD_BYTES = 240

export function packStateHead(initial: Mat4, allowFuse: boolean): ArrayBuffer {
  const buffer = new ArrayBuffer(STATE_HEAD_BYTES)
  const f = new Float32Array(buffer)
  const u = new Uint32Array(buffer)
  f.set(initial, 0)
  f.set(initial, 16)
  f.set(initial, 32)
  f[48] = initial[12]
  f[49] = initial[13]
  f[50] = initial[14]
  f[51] = 3e38
  u[58] = allowFuse ? 1 : 0
  return buffer
}

const STATUSES: TrackStatus[] = ['good', 'poor', 'failed']

export function readState(buffer: ArrayBuffer): TrackOutcome {
  const f = new Float32Array(buffer)
  const u = new Uint32Array(buffer)
  const m = f.subarray(132, 140)
  return {
    pose: orthonormalised(f.subarray(0, 16)),
    status: STATUSES[u[56]] ?? 'failed',
    fused: u[57] === 1,
    inlierShare: m[0],
    freeShare: m[1],
    rms: m[2],
    jump: m[3],
    jumpAngle: m[4],
    conditioning: m[5],
    residuals: m[6],
    depthPixels: m[7],
    iterations: u[55],
    eigenvalues: Array.from(f.subarray(60, 66)),
  }
}
