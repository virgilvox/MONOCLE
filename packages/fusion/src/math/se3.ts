/**
 * The SE(3) exponential map for pose updates.
 *
 * A twist is six numbers `[vx, vy, vz, wx, wy, wz]`: translation first, then
 * rotation (axis times angle), as Sophus orders them. Updates are applied on
 * the left, `T <- exp(xi) * T`, so a twist is expressed in the frame `T` maps
 * into (the volume's frame for a camera pose). With that convention the
 * derivative of a moved point `p` is `[I | -[p]x]`, which keeps the tracker's
 * Jacobian a dot and a cross product.
 */

import { identity, multiply, type Mat4 } from './mat4'

export type Twist = [number, number, number, number, number, number]

/** exp(xi) as a 4x4 transform. */
export function expTwist(xi: ArrayLike<number>): Mat4 {
  const v = [xi[0], xi[1], xi[2]]
  const w = [xi[3], xi[4], xi[5]]
  const theta2 = w[0] * w[0] + w[1] * w[1] + w[2] * w[2]
  const theta = Math.sqrt(theta2)

  // A = sin(t)/t, B = (1 - cos t)/t^2, C = (t - sin t)/t^3, with series near 0.
  let a: number
  let b: number
  let c: number
  if (theta < 1e-6) {
    a = 1 - theta2 / 6
    b = 0.5 - theta2 / 24
    c = 1 / 6 - theta2 / 120
  } else {
    a = Math.sin(theta) / theta
    b = (1 - Math.cos(theta)) / theta2
    c = (theta - Math.sin(theta)) / (theta2 * theta)
  }

  // W = [w]x and W^2, row-major.
  const W = [0, -w[2], w[1], w[2], 0, -w[0], -w[1], w[0], 0]
  const W2 = new Array<number>(9)
  for (let r = 0; r < 3; r++) {
    for (let col = 0; col < 3; col++) {
      let s = 0
      for (let k = 0; k < 3; k++) s += W[r * 3 + k] * W[k * 3 + col]
      W2[r * 3 + col] = s
    }
  }

  const m = identity()
  const V = new Array<number>(9)
  for (let r = 0; r < 3; r++) {
    for (let col = 0; col < 3; col++) {
      const eye = r === col ? 1 : 0
      m[col * 4 + r] = eye + a * W[r * 3 + col] + b * W2[r * 3 + col]
      V[r * 3 + col] = eye + b * W[r * 3 + col] + c * W2[r * 3 + col]
    }
  }
  for (let r = 0; r < 3; r++) {
    m[12 + r] = V[r * 3] * v[0] + V[r * 3 + 1] * v[1] + V[r * 3 + 2] * v[2]
  }
  return m
}

/** `exp(xi) * pose`: a left update. */
export function applyTwist(xi: ArrayLike<number>, pose: Mat4): Mat4 {
  return multiply(expTwist(xi), pose)
}

/** The rotation about a unit `axis` through `point` by `angle`, as a twist. */
export function axisRotationTwist(
  axis: readonly [number, number, number],
  point: readonly [number, number, number],
  angle: number,
): Twist {
  // Rotating about a line through q: w = axis * angle, v = -w x q = q x w.
  const w: [number, number, number] = [axis[0] * angle, axis[1] * angle, axis[2] * angle]
  return [
    point[1] * w[2] - point[2] * w[1],
    point[2] * w[0] - point[0] * w[2],
    point[0] * w[1] - point[1] * w[0],
    w[0],
    w[1],
    w[2],
  ]
}
