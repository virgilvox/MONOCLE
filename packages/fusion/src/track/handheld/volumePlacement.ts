/**
 * Where a hand-held scan's volume goes and how fine it is. The scan starts
 * with the camera at its first pose; the volume is a cube placed along that
 * first view, so whatever the camera points at when the scan starts is in
 * the middle of it.
 *
 * The live volume only has to track well and look right; the offline rebuild
 * fuses every frame again at a finer voxel once the poses are refined. So the
 * presets favour a wide truncation band (a wide basin for tracking) over
 * thin detail.
 */

import type { Intrinsics } from '../../camera/intrinsics'
import type { Mat4 } from '../../math/mat4'
import type { GridSpec } from '../../volume/grid'

export type ScanPreset = 'object' | 'person' | 'room'

export interface VolumePreset {
  /** Edge of the cube, metres. */
  size: number
  /** Voxel edge, metres. */
  voxel: number
  /** Truncation distance, metres. */
  truncation: number
  /**
   * Readings farther than this are dropped, metres. Depth noise grows with
   * the square of distance, and a far reading is worth more to a room than
   * to an object, whose volume ends well before it.
   */
  maxDepth: number
}

export const VOLUME_PRESETS: Record<ScanPreset, VolumePreset> = {
  // A shoe, a bust, a toy: 0.768 m cube at 3 mm, 256^3, 64 MiB, the most
  // the app's fusion worker allocates.
  object: { size: 0.768, voxel: 0.003, truncation: 0.015, maxDepth: 2 },
  // A seated or standing person: 2 m cube at 8 mm, 250^3, 60 MiB.
  person: { size: 2, voxel: 0.008, truncation: 0.04, maxDepth: 3 },
  // A room: 5.12 m cube at 2 cm, 256^3, 64 MiB.
  room: { size: 5.12, voxel: 0.02, truncation: 0.08, maxDepth: 4 },
}

/**
 * The median depth (metres) of the middle third of a raw frame, or
 * `fallback` when it holds no reading in range. `step` samples every
 * step-th pixel each way, for a frame-rate caller.
 */
export function centralDepth(
  raw: Uint16Array,
  width: number,
  height: number,
  scale: number,
  range: { min: number; max: number },
  fallback = 1,
  step = 1,
): number {
  const values: number[] = []
  for (let y = Math.floor(height / 3); y < Math.ceil((2 * height) / 3); y += step) {
    for (let x = Math.floor(width / 3); x < Math.ceil((2 * width) / 3); x += step) {
      const z = raw[y * width + x] * scale
      if (z >= range.min && z <= range.max) values.push(z)
    }
  }
  if (values.length === 0) return fallback
  values.sort((a, b) => a - b)
  return values[Math.floor(values.length / 2)]
}

/**
 * The volume for a scan whose first frame is `raw` seen from `pose`. Objects
 * and people are centred where the first view's middle lands; a room is
 * centred a quarter of its size ahead of the camera, so turning around in
 * place stays inside it.
 */
export function placeVolume(
  preset: VolumePreset & { kind: ScanPreset },
  raw: Uint16Array,
  k: Intrinsics,
  scale: number,
  pose: Mat4,
  range = { min: 0.2, max: 5 },
): GridSpec {
  const depth = centralDepth(raw, k.width, k.height, scale, range)
  const ahead = preset.kind === 'room' ? Math.min(depth, preset.size / 4) : depth
  const centre = [0, 1, 2].map((a) => pose[12 + a] + pose[8 + a] * ahead)
  const dim = Math.round(preset.size / preset.voxel)
  const half = (dim * preset.voxel) / 2
  return {
    origin: [centre[0] - half, centre[1] - half, centre[2] - half],
    voxelSize: preset.voxel,
    dims: [dim, dim, dim],
  }
}
