/**
 * What a fusion session needs from an engine, so the same session code runs
 * on the GPU in the app and on the CPU reference in tests and replays.
 */

import type { Intrinsics } from '../camera/intrinsics'
import type { Mat4 } from '../math/mat4'
import type { MeshData } from '../mesh/surfaceNets'
import type { CylinderCrop, TurntableAxis } from '../pose/turntable'
import type { GridSpec } from '../volume/grid'

/** Keep only the points in the cylinder above a turntable's platter. */
export interface TurntableCrop {
  axis: TurntableAxis
  cylinder: CylinderCrop
}

export interface MeshRequest {
  /** Voxels with no more weight than this count as unobserved. */
  minWeight?: number
  /** Keep only vertices inside this box, volume frame. */
  crop?: { min: [number, number, number]; max: [number, number, number] }
}

export interface FusionBackend {
  readonly grid: GridSpec
  /** The depth camera, at the size frames arrive in. */
  readonly camera: Intrinsics
  /**
   * Fuse one raw depth frame (`camera.width * camera.height` values) seen
   * from `pose`, camera to volume. With `crop`, pixels outside the cylinder
   * are dropped first. `k` overrides the intrinsics for this frame (a rig of
   * several sensors at one resolution); it must match `camera`'s size.
   */
  integrate(raw: Uint16Array, pose: Mat4, crop?: TurntableCrop, k?: Intrinsics): void
  extractMesh(request?: MeshRequest): Promise<MeshData>
  reset(): void
  destroy(): void
}

/** The intrinsics for one frame: `k` if given, after checking its size. */
export function frameIntrinsics(camera: Intrinsics, k?: Intrinsics): Intrinsics {
  if (!k) return camera
  if (k.width !== camera.width || k.height !== camera.height) {
    throw new Error(
      `frame intrinsics are ${k.width}x${k.height}, the engine's ${camera.width}x${camera.height}`,
    )
  }
  return k
}
