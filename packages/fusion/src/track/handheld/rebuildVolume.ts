/**
 * The volume a hand-held scan is fused again in once it is done: fitted to
 * what the camera looked at, as fine as a voxel budget allows.
 *
 * The live volume is a fixed cube sized for tracking, and the subject
 * usually fills a small part of it. Spending the same memory on the subject
 * alone gives a much finer surface: TUM teddy, scanned with the person
 * preset at 8 mm, comes out at 2.5 mm from the same tracked poses, with its
 * fur and the folds of its shirt.
 *
 * What the camera looked at is where the middle of each fused view met the
 * surface (`viewDepth`, `lookAtPoint`). Their spread, less the odd stray
 * look, plus a margin for the subject's far side, is the box.
 */

import type { Vec3 } from '../../math/mat4'
import type { GridSpec } from '../../volume/grid'
import { centralDepth, type ScanPreset } from './volumePlacement'

export interface RebuildLimits {
  /** The finest voxel worth fusing at, metres: past it the depth's own noise rules. */
  finest: number
  /** Added round the looked-at points on every side, metres: the subject's far side. */
  margin: number
  /** The least truncation distance, metres: a band wider than local pose error. */
  truncation: number
}

export const REBUILD_LIMITS: Record<ScanPreset, RebuildLimits> = {
  object: { finest: 0.001, margin: 0.1, truncation: 0.006 },
  person: { finest: 0.002, margin: 0.25, truncation: 0.01 },
  room: { finest: 0.005, margin: 0.5, truncation: 0.025 },
}

/**
 * Voxels a rebuild allocates at most: about 290^3. Its distances, colours
 * and the mesher's cell index take 4 bytes a voxel each, about 290 MiB at
 * the peak, with the live volume freed first.
 */
export const REBUILD_VOXEL_BUDGET = 24e6

/** Fewer looks than this and the box is the live volume's. */
export const MIN_LOOKS = 10

/** The share of looks at each end of an axis treated as strays. */
const STRAY = 0.02

/** Truncation in voxels, as the live presets use. */
const TRUNCATION_VOXELS = 5

export interface RebuildVolumeInput {
  preset: ScanPreset
  /** The live volume; the rebuild stays inside it. */
  live: GridSpec
  /** Where the middle of each fused view met the surface, scan frame, metres. */
  lookAt: readonly Vec3[]
  /** Most voxels to allocate. */
  budget?: number
}

export interface RebuildVolume {
  grid: GridSpec
  truncation: number
}

/**
 * The depth (metres) where the middle of a view met the surface, sampled
 * sparsely so it costs little per frame; null when the middle holds no
 * reading in range.
 */
export function viewDepth(
  raw: Uint16Array,
  width: number,
  height: number,
  scale: number,
  range: { min: number; max: number },
): number | null {
  const depth = centralDepth(raw, width, height, scale, range, Number.NaN, 4)
  return Number.isFinite(depth) ? depth : null
}

/** The point `depth` metres down the optical axis of a camera at `pose` (camera to world). */
export function lookAtPoint(pose: ArrayLike<number>, depth: number): Vec3 {
  return [0, 1, 2].map((a) => pose[12 + a] + pose[8 + a] * depth) as Vec3
}

export function rebuildVolume(input: RebuildVolumeInput): RebuildVolume {
  const limits = REBUILD_LIMITS[input.preset]
  const budget = input.budget ?? REBUILD_VOXEL_BUDGET
  const { live } = input
  const liveLo = live.origin
  const liveHi = [0, 1, 2].map((a) => live.origin[a] + live.dims[a] * live.voxelSize)
  let lo = [...liveLo]
  let hi = [...liveHi]
  if (input.lookAt.length >= MIN_LOOKS) {
    const fitted = [0, 1, 2].map((a) => {
      const values = input.lookAt.map((p) => p[a]).sort((x, y) => x - y)
      return [
        Math.max(liveLo[a], quantile(values, STRAY) - limits.margin),
        Math.min(liveHi[a], quantile(values, 1 - STRAY) + limits.margin),
      ]
    })
    // Looks that all fall outside the live volume fit nothing in it.
    if (fitted.every(([l, h]) => h > l)) {
      lo = fitted.map(([l]) => l)
      hi = fitted.map(([, h]) => h)
    }
  }
  const extent = [0, 1, 2].map((a) => hi[a] - lo[a])
  const voxel = Math.max(limits.finest, Math.cbrt((extent[0] * extent[1] * extent[2]) / budget))
  return {
    grid: {
      origin: lo as Vec3,
      voxelSize: voxel,
      dims: extent.map((e) => Math.max(1, Math.floor(e / voxel))) as Vec3,
    },
    truncation: Math.max(limits.truncation, TRUNCATION_VOXELS * voxel),
  }
}

/** The value a share `q` of the way through `sorted`, interpolated. */
function quantile(sorted: readonly number[], q: number): number {
  const at = q * (sorted.length - 1)
  const below = Math.floor(at)
  const above = Math.min(sorted.length - 1, below + 1)
  return sorted[below] + (sorted[above] - sorted[below]) * (at - below)
}

/** Look-at points of the frames a scan fused (pose camera to scan frame, view depth). */
export function lookAtPoints(
  frames: readonly { fused: boolean; pose: ArrayLike<number> | null; viewDepth: number | null }[],
): Vec3[] {
  const points: Vec3[] = []
  for (const frame of frames) {
    if (frame.fused && frame.pose && frame.viewDepth !== null) {
      points.push(lookAtPoint(frame.pose, frame.viewDepth))
    }
  }
  return points
}
