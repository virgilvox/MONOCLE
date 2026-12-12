/**
 * The uniform blocks the kernels read, packed into ArrayBuffers in the exact
 * layout of the WGSL structs in `wgsl/common.ts`. Every field is a 4-byte
 * scalar or a 4x4 matrix, so offsets follow declaration order with no hidden
 * padding beyond what is spelled out.
 */

import type { DepthInput } from '../camera/depthInput'
import type { Intrinsics } from '../camera/intrinsics'
import { MAX_INCIDENCE, axialSigma } from '../camera/noise'
import { invertRigid, type Mat4 } from '../math/mat4'
import type { CylinderCrop, TurntableAxis } from '../pose/turntable'
import type { GridSpec } from '../volume/grid'
import type { IntegrateOptions } from '../volume/tsdfVolume'

/** struct Camera: camFromWorld, worldFromCam, fx fy cx cy, width height pad pad. */
export const CAMERA_BYTES = 160

/** `hasColour`: the frame's colour is in the colour buffer (see `CAMERA_STRUCT`). */
export function packCamera(k: Intrinsics, pose: Mat4, hasColour = false): ArrayBuffer {
  const buffer = new ArrayBuffer(CAMERA_BYTES)
  const f = new Float32Array(buffer)
  const u = new Uint32Array(buffer)
  f.set(invertRigid(pose), 0)
  f.set(pose, 16)
  f[32] = k.fx
  f[33] = k.fy
  f[34] = k.cx
  f[35] = k.cy
  u[36] = k.width
  u[37] = k.height
  u[39] = hasColour ? 1 : 0
  return buffer
}

/** struct Grid: origin (vec3) + voxel, dims (vec3<u32>) + pad. */
export const GRID_BYTES = 32

export function packGrid(grid: GridSpec): ArrayBuffer {
  const buffer = new ArrayBuffer(GRID_BYTES)
  const f = new Float32Array(buffer)
  const u = new Uint32Array(buffer)
  f.set(grid.origin, 0)
  f[3] = grid.voxelSize
  u.set(grid.dims, 4)
  return buffer
}

/** struct FrameParams: sixteen 4-byte fields. */
export const FRAME_BYTES = 64

export function packFrame(input: DepthInput, fuse: IntegrateOptions): ArrayBuffer {
  const buffer = new ArrayBuffer(FRAME_BYTES)
  const f = new Float32Array(buffer)
  const u = new Uint32Array(buffer)
  f[0] = input.scale
  f[1] = input.minDepth
  f[2] = input.maxDepth
  f[3] = input.edges?.jump ?? 0
  f[4] = input.edges?.slope ?? 0
  u[5] = input.edges ? 1 : 0
  f[6] = fuse.truncation
  f[7] = fuse.maxWeight
  f[8] = fuse.weightModel.epsilon
  u[9] = fuse.weightModel.kind === 'behindDecay' ? 1 : 0
  u[10] = fuse.weightModel.noiseWeighted ? 1 : 0
  f[11] = fuse.weightModel.maxIncidence ?? MAX_INCIDENCE
  u[12] = fuse.depthLookup === 'bilinear' ? 1 : 0
  f[13] = fuse.bilinearAgreement
  f[14] = axialSigma(0.6)
  return buffer
}

/** struct MeshParams: minWeight, crop flag, then the crop box min and max. */
export const MESH_BYTES = 48

export function packMesh(
  minWeight: number,
  crop: { min: [number, number, number]; max: [number, number, number] } | undefined,
  maxVertices: number,
  maxTriangles: number,
): ArrayBuffer {
  const buffer = new ArrayBuffer(MESH_BYTES)
  const f = new Float32Array(buffer)
  const u = new Uint32Array(buffer)
  f[0] = minWeight
  u[1] = crop ? 1 : 0
  u[2] = maxVertices
  u[3] = maxTriangles
  if (crop) {
    f.set(crop.min, 4)
    f.set(crop.max, 8)
  }
  return buffer
}

/** struct CropParams: axis + radius, point + minHeight, maxHeight + pad. */
export const CROP_BYTES = 48

export function packCrop(axis: TurntableAxis, cylinder: CylinderCrop): ArrayBuffer {
  const buffer = new ArrayBuffer(CROP_BYTES)
  const f = new Float32Array(buffer)
  f.set(axis.axis, 0)
  f[3] = cylinder.radius
  f.set(axis.point, 4)
  f[7] = cylinder.minHeight
  f[8] = cylinder.maxHeight
  return buffer
}
