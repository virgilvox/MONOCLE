/**
 * 4x4 rigid transforms, column-major like WGSL's mat4x4 and three.js, so a
 * pose goes to the GPU without reordering. Element (row r, column c) is
 * `m[c * 4 + r]`. Poses here are rigid (rotation and translation only), which
 * lets `invertRigid` skip a general inverse.
 */

export type Mat4 = Float64Array

export type Vec3 = [number, number, number]

export function identity(): Mat4 {
  const m = new Float64Array(16)
  m[0] = m[5] = m[10] = m[15] = 1
  return m
}

/** Element at row `r`, column `c`. */
export function at(m: Mat4, r: number, c: number): number {
  return m[c * 4 + r]
}

/** A pose from a row-major 3x3 rotation and a translation. */
export function fromRotationTranslation(rotation: ArrayLike<number>, t: Vec3): Mat4 {
  const m = identity()
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) m[c * 4 + r] = rotation[r * 3 + c]
  }
  m[12] = t[0]
  m[13] = t[1]
  m[14] = t[2]
  return m
}

/** A pose from 16 numbers in row-major order, as text files usually list them. */
export function fromRowMajor(values: ArrayLike<number>): Mat4 {
  const m = new Float64Array(16)
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) m[c * 4 + r] = values[r * 4 + c]
  }
  return m
}

/** Four rows of four, as JSON records and Python's numpy read a pose. */
export function toRows(m: Mat4): number[][] {
  return [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => m[c * 4 + r]))
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float64Array(16)
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k]
      out[c * 4 + r] = sum
    }
  }
  return out
}

/** The inverse of a rigid transform: transpose the rotation, rotate back the translation. */
export function invertRigid(m: Mat4): Mat4 {
  const out = identity()
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) out[c * 4 + r] = m[r * 4 + c]
  }
  const tx = m[12]
  const ty = m[13]
  const tz = m[14]
  for (let r = 0; r < 3; r++) {
    out[12 + r] = -(out[r] * tx + out[4 + r] * ty + out[8 + r] * tz)
  }
  return out
}

export function transformPoint(m: Mat4, p: Vec3): Vec3 {
  const [x, y, z] = p
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ]
}

export function translation(m: Mat4): Vec3 {
  return [m[12], m[13], m[14]]
}

/** The angle of a pose's rotation, in radians (0 to pi). */
export function rotationAngle(m: Mat4): number {
  const trace = m[0] + m[5] + m[10]
  return Math.acos(Math.min(1, Math.max(-1, (trace - 1) / 2)))
}

/** Rotation angle and translation length of the motion from `a` to `b`. */
export function poseDistance(a: Mat4, b: Mat4): { angle: number; distance: number } {
  const delta = multiply(invertRigid(a), b)
  const [x, y, z] = translation(delta)
  return { angle: rotationAngle(delta), distance: Math.hypot(x, y, z) }
}

/** A copy as Float32Array, the layout a WGSL `mat4x4<f32>` uniform expects. */
export function toFloat32(m: Mat4): Float32Array {
  return Float32Array.from(m)
}

/**
 * The nearest rigid pose by Gram-Schmidt on the rotation columns: poses read
 * back from f32 drift off orthonormal by about 1e-7 per frame otherwise.
 */
export function orthonormalised(m: ArrayLike<number>): Mat4 {
  const out = identity()
  const c0 = [m[0], m[1], m[2]]
  const n0 = Math.hypot(c0[0], c0[1], c0[2])
  for (let i = 0; i < 3; i++) c0[i] /= n0
  const c1 = [m[4], m[5], m[6]]
  const d = c0[0] * c1[0] + c0[1] * c1[1] + c0[2] * c1[2]
  for (let i = 0; i < 3; i++) c1[i] -= d * c0[i]
  const n1 = Math.hypot(c1[0], c1[1], c1[2])
  for (let i = 0; i < 3; i++) c1[i] /= n1
  const c2 = [
    c0[1] * c1[2] - c0[2] * c1[1],
    c0[2] * c1[0] - c0[0] * c1[2],
    c0[0] * c1[1] - c0[1] * c1[0],
  ]
  for (let i = 0; i < 3; i++) {
    out[i] = c0[i]
    out[4 + i] = c1[i]
    out[8 + i] = c2[i]
    out[12 + i] = m[12 + i]
  }
  return out
}
