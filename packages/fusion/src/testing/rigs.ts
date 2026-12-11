/**
 * A turntable scanner as an analytic scene: a fixed depth camera looking down
 * at a platter, an object that turns with it, and a room that does not. The
 * axis is known exactly, so a test can fuse by motor angle and measure the
 * mesh against the true object.
 */

import type { DepthImage } from '../camera/depthImage'
import type { Intrinsics } from '../camera/intrinsics'
import { invertRigid, type Mat4, transformPoint, type Vec3 } from '../math/mat4'
import type { CylinderCrop, TurntableAxis } from '../pose/turntable'
import {
  box,
  cylinderY,
  lookAt,
  plane,
  renderDepth,
  type Sdf,
  sphere,
  testCamera,
  turnedAboutY,
  union,
} from './scenes'

export interface TurntableRig {
  k: Intrinsics
  /** Camera to world. The camera never moves. */
  camera: Mat4
  /** The axis in the camera frame, as calibration would find it. */
  axis: TurntableAxis
  /** A cylinder that holds the object and leaves the platter and room out. */
  crop: CylinderCrop
  /** The platter centre in the world. */
  centre: Vec3
  /** Depth seen with the platter at `degrees` (anticlockwise from above). */
  frameAt(degrees: number): DepthImage
  /**
   * Distance from a point of the volume (the object frame, which is the
   * camera frame at angle 0) to the true object surface, metres.
   */
  errorAt(p: Vec3): number
}

export function turntableRig(k: Intrinsics = testCamera(320, 240)): TurntableRig {
  const centre: Vec3 = [0, 0.1, 0.8]
  // Not symmetric about the axis, so a wrong angle would show.
  const object: Sdf = union(
    box([0.0, 0.05, 0.8], [0.035, 0.05, 0.025]),
    sphere(0.03, 0.065, 0.83, 0.035),
    cylinderY([0, 0.105, 0.8], 0.1, 0.005),
  )
  const room = union(plane([0, -1, 0], -0.2), plane([0, 0, -1], -1.4))
  const camera = lookAt([0, -0.25, 0.15], [0, 0.05, 0.8])
  const toCamera = invertRigid(camera)
  // World up is -y; as a direction in the camera frame.
  const up = transformPoint(toCamera, [0, -1, 0]).map((v, i) => v - toCamera[12 + i]) as Vec3
  return {
    k,
    camera,
    axis: { axis: up, point: transformPoint(toCamera, centre), direction: 1 },
    crop: { radius: 0.09, minHeight: 0.003, maxHeight: 0.2 },
    centre,
    frameAt: (degrees) =>
      renderDepth(union(room, turnedAboutY(object, centre, (degrees * Math.PI) / 180)), k, camera),
    errorAt: (p) => Math.abs(object(...transformPoint(camera, p))),
  }
}
