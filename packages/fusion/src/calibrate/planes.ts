/**
 * Plane fitting in depth: total least squares over a point set, and RANSAC
 * for picking the dominant plane out of a cluttered view.
 */

import { symmetricEigen } from '../math/eigen'
import type { Vec3 } from '../math/mat4'

/** The plane `normal . x = offset`, normal unit length. */
export interface Plane {
  normal: Vec3
  offset: number
}

/** Least-squares plane through `points` (xyz triples), normal facing the origin (the camera). */
export function fitPlane(
  points: ArrayLike<number>,
  count = points.length / 3,
): Plane & { rms: number } {
  let cx = 0
  let cy = 0
  let cz = 0
  for (let i = 0; i < count; i++) {
    cx += points[i * 3]
    cy += points[i * 3 + 1]
    cz += points[i * 3 + 2]
  }
  cx /= count
  cy /= count
  cz /= count
  const c = new Float64Array(9)
  for (let i = 0; i < count; i++) {
    const x = points[i * 3] - cx
    const y = points[i * 3 + 1] - cy
    const z = points[i * 3 + 2] - cz
    c[0] += x * x
    c[1] += x * y
    c[2] += x * z
    c[4] += y * y
    c[5] += y * z
    c[8] += z * z
  }
  c[3] = c[1]
  c[6] = c[2]
  c[7] = c[5]
  const { values, vectors } = symmetricEigen(c, 3)
  let normal = vectors[0] as Vec3
  let offset = normal[0] * cx + normal[1] * cy + normal[2] * cz
  // Face the camera: the origin is on the positive side, so offset < 0.
  if (offset > 0) {
    normal = [-normal[0], -normal[1], -normal[2]]
    offset = -offset
  }
  return { normal, offset, rms: Math.sqrt(Math.max(0, values[0]) / count) }
}

export interface RansacOptions {
  /** Inlier distance, metres. */
  threshold: number
  iterations: number
  /** Deterministic generator returning [0, 1). */
  random: () => number
}

/** The plane with the most inliers among `points`, refitted to them, and the inlier indices. */
export function ransacPlane(
  points: Float64Array | Float32Array,
  options: RansacOptions,
): { plane: Plane & { rms: number }; inliers: number[] } | null {
  const n = points.length / 3
  if (n < 3) return null
  let best: number[] = []
  for (let it = 0; it < options.iterations; it++) {
    const a = Math.floor(options.random() * n)
    const b = Math.floor(options.random() * n)
    const c = Math.floor(options.random() * n)
    if (a === b || b === c || a === c) continue
    const ux = points[b * 3] - points[a * 3]
    const uy = points[b * 3 + 1] - points[a * 3 + 1]
    const uz = points[b * 3 + 2] - points[a * 3 + 2]
    const vx = points[c * 3] - points[a * 3]
    const vy = points[c * 3 + 1] - points[a * 3 + 1]
    const vz = points[c * 3 + 2] - points[a * 3 + 2]
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz)
    if (len < 1e-12) continue
    nx /= len
    ny /= len
    nz /= len
    const d = nx * points[a * 3] + ny * points[a * 3 + 1] + nz * points[a * 3 + 2]
    const inliers: number[] = []
    for (let i = 0; i < n; i++) {
      const e = nx * points[i * 3] + ny * points[i * 3 + 1] + nz * points[i * 3 + 2] - d
      if (Math.abs(e) <= options.threshold) inliers.push(i)
    }
    if (inliers.length > best.length) best = inliers
  }
  if (best.length < 3) return null
  const chosen = new Float64Array(best.length * 3)
  best.forEach((p, i) => {
    chosen[i * 3] = points[p * 3]
    chosen[i * 3 + 1] = points[p * 3 + 1]
    chosen[i * 3 + 2] = points[p * 3 + 2]
  })
  return { plane: fitPlane(chosen), inliers: best }
}

/** A small seeded generator (Park-Miller), so calibration runs are repeatable. */
export function seededRandom(seed = 1): () => number {
  let state = seed % 2147483647
  if (state <= 0) state += 2147483646
  return () => {
    state = (state * 16807) % 2147483647
    return (state - 1) / 2147483646
  }
}
