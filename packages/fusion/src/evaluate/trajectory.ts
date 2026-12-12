/**
 * Trajectory error against ground truth, the way the TUM RGB-D benchmark
 * scores it: absolute trajectory error (ATE) after the rigid alignment that
 * best maps the estimate onto the truth (Horn 1987, unit quaternions), and
 * relative pose error (RPE) over a fixed frame gap, which measures drift and
 * needs no alignment.
 */

import { symmetricEigen } from '../math/eigen'
import { invertRigid, multiply, poseDistance, type Mat4, type Vec3 } from '../math/mat4'

export interface RigidAlignment {
  /** Row-major 3x3 rotation taking estimate positions to the truth's frame. */
  rotation: number[]
  translation: Vec3
}

/** The rotation and translation minimising sum |R e_i + t - g_i|^2. */
export function alignRigid(estimate: Vec3[], truth: Vec3[]): RigidAlignment {
  const n = estimate.length
  if (n !== truth.length || n < 3) throw new Error('need at least 3 matched positions')
  const ce = [0, 0, 0]
  const cg = [0, 0, 0]
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) {
      ce[a] += estimate[i][a] / n
      cg[a] += truth[i][a] / n
    }
  }
  const s = new Array(9).fill(0)
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) {
        s[a * 3 + b] += (estimate[i][a] - ce[a]) * (truth[i][b] - cg[b])
      }
    }
  }
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = s
  const nMat = [
    xx + yy + zz,
    yz - zy,
    zx - xz,
    xy - yx,
    yz - zy,
    xx - yy - zz,
    xy + yx,
    zx + xz,
    zx - xz,
    xy + yx,
    -xx + yy - zz,
    yz + zy,
    xy - yx,
    zx + xz,
    yz + zy,
    -xx - yy + zz,
  ]
  const { vectors } = symmetricEigen(nMat, 4)
  const [w, x, y, z] = vectors[3]
  const rotation = [
    w * w + x * x - y * y - z * z,
    2 * (x * y - w * z),
    2 * (x * z + w * y),
    2 * (x * y + w * z),
    w * w - x * x + y * y - z * z,
    2 * (y * z - w * x),
    2 * (x * z - w * y),
    2 * (y * z + w * x),
    w * w - x * x - y * y + z * z,
  ]
  const translation = [0, 1, 2].map(
    (r) =>
      cg[r] - (rotation[r * 3] * ce[0] + rotation[r * 3 + 1] * ce[1] + rotation[r * 3 + 2] * ce[2]),
  ) as Vec3
  return { rotation, translation }
}

export interface TrajectoryError {
  /** Poses compared. */
  count: number
  rmse: number
  mean: number
  median: number
  max: number
}

function summarise(errors: number[]): TrajectoryError {
  const sorted = [...errors].sort((a, b) => a - b)
  const n = sorted.length
  return {
    count: n,
    rmse: Math.sqrt(sorted.reduce((s, e) => s + e * e, 0) / Math.max(1, n)),
    mean: sorted.reduce((s, e) => s + e, 0) / Math.max(1, n),
    median: n ? sorted[Math.floor(n / 2)] : 0,
    max: n ? sorted[n - 1] : 0,
  }
}

/** ATE over the frames where both poses exist (null estimates are skipped). */
export function absoluteTrajectoryError(
  estimate: (Mat4 | null)[],
  truth: Mat4[],
): TrajectoryError & { alignment: RigidAlignment } {
  const e: Vec3[] = []
  const g: Vec3[] = []
  estimate.forEach((pose, i) => {
    if (!pose || !truth[i]) return
    e.push([pose[12], pose[13], pose[14]])
    g.push([truth[i][12], truth[i][13], truth[i][14]])
  })
  const alignment = alignRigid(e, g)
  const r = alignment.rotation
  const t = alignment.translation
  const errors = e.map((p, i) =>
    Math.hypot(
      ...[0, 1, 2].map(
        (a) => r[a * 3] * p[0] + r[a * 3 + 1] * p[1] + r[a * 3 + 2] * p[2] + t[a] - g[i][a],
      ),
    ),
  )
  return { ...summarise(errors), alignment }
}

/**
 * RPE translation and rotation over pairs `gap` frames apart, both known.
 * With TUM's 30 Hz, gap 30 gives drift per second.
 */
export function relativePoseError(
  estimate: (Mat4 | null)[],
  truth: Mat4[],
  gap: number,
): { translation: TrajectoryError; rotation: TrajectoryError } {
  const dt: number[] = []
  const dr: number[] = []
  for (let i = 0; i + gap < estimate.length; i++) {
    const a = estimate[i]
    const b = estimate[i + gap]
    if (!a || !b || !truth[i] || !truth[i + gap]) continue
    const est = multiply(invertRigid(a), b)
    const tru = multiply(invertRigid(truth[i]), truth[i + gap])
    const { distance, angle } = poseDistance(tru, est)
    dt.push(distance)
    dr.push(angle)
  }
  return { translation: summarise(dt), rotation: summarise(dr) }
}
