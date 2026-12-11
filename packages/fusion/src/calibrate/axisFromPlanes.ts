/**
 * Find a turntable's axis from a flat board turned through known angles.
 *
 * Any flat board standing on the platter (the Ciclop's chessboard works, but
 * nothing on it is read) is seen by the depth camera as a plane at each motor
 * angle. As the board turns:
 *
 * - its normal sweeps a cone about the axis, so the normals' tips lie on a
 *   circle whose plane is perpendicular to the axis: the axis direction is
 *   the smallest principal direction of the normals;
 * - the board keeps a fixed signed distance e from the axis, so for each
 *   angle `n_k . q - d_k = e`, which is linear in the axis point q and e.
 *
 * Along the axis q is not fixed by the planes (a board parallel to the axis
 * says nothing about height), so the platter height comes from a reference
 * point: the foot of the board, where it stands on the platter. The angle the
 * normals turn through, against the motor's angles, gives the turning
 * direction and checks the motor's steps per degree.
 *
 * Only depth is used, and no pose is estimated from the scan itself.
 */

import { symmetricEigen } from '../math/eigen'
import type { Vec3 } from '../math/mat4'
import { choleskySolve } from '../math/normalEquations'
import type { TurntableAxis } from '../pose/turntable'
import type { Plane } from './planes'

export interface PlaneAtAngle {
  /** The motor's angle, degrees. */
  degrees: number
  plane: Plane
}

export interface AxisCalibration extends TurntableAxis {
  /** RMS of the plane equations at the solution, metres. */
  rms: number
  /** Turned angle of the normals per degree of motor angle: 1 when the motor settings are right. */
  angleScale: number
  /** The board's signed distance from the axis, metres. */
  boardOffset: number
}

export class CalibrationError extends Error {}

/**
 * Solve the axis from at least three planes spanning at least 20 degrees.
 * `up` is a rough upward direction in the camera frame (for a camera looking
 * at the platter, about [0, -1, 0]) used only to choose the axis' sign.
 * `footPoint` is any point on the platter top, such as the lowest point of
 * the board.
 */
export function axisFromPlanes(
  observations: PlaneAtAngle[],
  up: Vec3,
  footPoint: Vec3,
): AxisCalibration {
  if (observations.length < 3) throw new CalibrationError('Need the board at three or more angles.')
  const angles = observations.map((o) => o.degrees)
  if (Math.max(...angles) - Math.min(...angles) < 20) {
    throw new CalibrationError('Turn the board through at least 20 degrees.')
  }

  // Axis direction: normal of the plane through the normals' tips.
  const normals = observations.map((o) => o.plane.normal)
  const mean = [0, 1, 2].map((a) => normals.reduce((s, n) => s + n[a], 0) / normals.length)
  const cov = new Float64Array(9)
  for (const n of normals) {
    const d = [n[0] - mean[0], n[1] - mean[1], n[2] - mean[2]]
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) cov[r * 3 + c] += d[r] * d[c]
  }
  let axis = symmetricEigen(cov, 3).vectors[0] as Vec3
  if (dot(axis, up) < 0) axis = scale(axis, -1)

  // Turning direction and angle scale: in-plane angle of each normal against the first.
  const project = (n: Vec3): Vec3 => sub(n, scale(axis, dot(n, axis)))
  const p0 = project(normals[0])
  const turned = normals.map((n) => {
    const p = project(n)
    return Math.atan2(dot(axis, cross(p0, p)), dot(p0, p))
  })
  // Least-squares slope through the origin of turned (rad) on motor angle (rad) relative to the first.
  let sxy = 0
  let sxx = 0
  observations.forEach((o, i) => {
    const x = ((o.degrees - observations[0].degrees) * Math.PI) / 180
    sxy += x * turned[i]
    sxx += x * x
  })
  const slope = sxy / sxx
  const direction: 1 | -1 = slope >= 0 ? 1 : -1

  // Axis point and board offset: n_k . q - e = d_k, plus a . q = a . foot.
  const ata = new Float64Array(16)
  const atb = new Float64Array(4)
  const addRow = (row: number[], rhs: number, w: number): void => {
    for (let r = 0; r < 4; r++) {
      atb[r] += w * row[r] * rhs
      for (let c = 0; c < 4; c++) ata[r * 4 + c] += w * row[r] * row[c]
    }
  }
  for (const o of observations) addRow([...o.plane.normal, -1], o.plane.offset, 1)
  addRow([...axis, 0], dot(axis, footPoint), 1)
  const solution = choleskySolve(ata, atb, 4)
  if (!solution) throw new CalibrationError('The board planes do not pin down the axis.')
  const point: Vec3 = [solution[0], solution[1], solution[2]]
  const boardOffset = solution[3]
  let sq = 0
  for (const o of observations) {
    const e = dot(o.plane.normal, point) - boardOffset - o.plane.offset
    sq += e * e
  }
  return {
    axis,
    point,
    direction,
    rms: Math.sqrt(sq / observations.length),
    angleScale: Math.abs(slope),
    boardOffset,
  }
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s]
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
