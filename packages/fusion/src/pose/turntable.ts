/**
 * Poses for a turntable scan, from the motor's angle: no tracking.
 *
 * The camera stays still and the object turns about a fixed axis, given in
 * the camera's frame (unit direction `axis` through `point`). The volume is
 * fixed to the object, with the object frame equal to the camera frame at
 * angle 0. A point x in the camera at angle theta was at
 * `R(-theta) (x - q) + q` in the object frame, so the camera's pose in the
 * object frame is a pure rotation by -theta about the same axis.
 *
 * Knowing the angle is the oldest way to scan on a turntable, and it keeps
 * working where geometry alone cannot: a vase or a bottle looks the same at
 * every angle, so nothing in the depth says how far it turned.
 */

import type { DepthImage } from '../camera/depthImage'
import { createDepthImage } from '../camera/depthImage'
import type { Intrinsics } from '../camera/intrinsics'
import type { Mat4, Vec3 } from '../math/mat4'
import { axisRotationTwist, expTwist } from '../math/se3'
import type { GridSpec } from '../volume/grid'

export interface TurntableAxis {
  /** Unit direction of the axis in the camera frame, pointing up out of the platter. */
  axis: Vec3
  /** The platter's centre: the point where the axis meets the platter top. */
  point: Vec3
  /** +1 when a positive motor angle turns the platter anticlockwise seen from above (about `axis`), else -1. */
  direction: 1 | -1
}

/** The camera's pose in the object frame at motor angle `degrees`. */
export function turntablePose(t: TurntableAxis, degrees: number): Mat4 {
  const theta = (t.direction * degrees * Math.PI) / 180
  return expTwist(axisRotationTwist(t.axis, t.point, -theta))
}

export interface CylinderCrop {
  /** Keep points within this distance of the axis, metres. */
  radius: number
  /** Keep points this far above the platter top, metres: a few millimetres so the platter is left out. */
  minHeight: number
  /** And at most this far above it. */
  maxHeight: number
}

/**
 * Zero every pixel whose point lies outside the cylinder above the platter.
 * The static background and the base of the scanner do not turn with the
 * object, so fused under the object's poses they would smear into rings.
 */
export function cropToCylinder(
  depth: DepthImage,
  k: Intrinsics,
  t: TurntableAxis,
  crop: CylinderCrop,
): DepthImage {
  const out = createDepthImage(depth.width, depth.height)
  const [ax, ay, az] = t.axis
  const [qx, qy, qz] = t.point
  const r2 = crop.radius * crop.radius
  for (let v = 0; v < depth.height; v++) {
    for (let u = 0; u < depth.width; u++) {
      const i = v * depth.width + u
      const z = depth.data[i]
      if (z <= 0) continue
      const dx = ((u - k.cx) * z) / k.fx - qx
      const dy = ((v - k.cy) * z) / k.fy - qy
      const dz = z - qz
      const h = dx * ax + dy * ay + dz * az
      if (h < crop.minHeight || h > crop.maxHeight) continue
      const rx = dx - h * ax
      const ry = dy - h * ay
      const rz = dz - h * az
      if (rx * rx + ry * ry + rz * rz > r2) continue
      out.data[i] = z
    }
  }
  return out
}

/**
 * The smallest grid of `voxelSize` voxels, axis-aligned in the object frame
 * (the camera frame at angle 0), that holds the crop cylinder, with one
 * spare voxel on every side. Its bounds are those of the cylinder's two end
 * discs: a disc of radius r about unit axis a reaches r sqrt(1 - a_i^2)
 * along coordinate i.
 */
export function cylinderGrid(t: TurntableAxis, crop: CylinderCrop, voxelSize: number): GridSpec {
  const origin: Vec3 = [0, 0, 0]
  const dims: [number, number, number] = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    const a = t.axis[i]
    const reach = crop.radius * Math.sqrt(Math.max(0, 1 - a * a))
    const bottom = t.point[i] + a * crop.minHeight
    const top = t.point[i] + a * crop.maxHeight
    const lo = Math.min(bottom, top) - reach - voxelSize
    const hi = Math.max(bottom, top) + reach + voxelSize
    origin[i] = lo
    dims[i] = Math.ceil((hi - lo) / voxelSize)
  }
  return { origin, voxelSize, dims }
}
