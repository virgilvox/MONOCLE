/**
 * Per-pixel surface normals and incidence angles from a depth image, by
 * central differences of the back-projected points. A pixel whose four
 * neighbours are not all valid gets no normal (NaN), so a normal never spans
 * a depth edge or a hole.
 */

import type { DepthImage } from './depthImage'
import type { Intrinsics } from './intrinsics'

export interface NormalMap {
  width: number
  height: number
  /** xyz per pixel, camera frame, facing the camera; NaN where unknown. */
  normals: Float32Array
  /** Angle between the normal and the ray back to the camera, radians; NaN where unknown. */
  incidence: Float32Array
}

export function computeNormals(depth: DepthImage, k: Intrinsics): NormalMap {
  const { width, height, data } = depth
  const normals = new Float32Array(width * height * 3).fill(NaN)
  const incidence = new Float32Array(width * height).fill(NaN)
  const point = (u: number, v: number, z: number): [number, number, number] => [
    ((u - k.cx) * z) / k.fx,
    ((v - k.cy) * z) / k.fy,
    z,
  ]
  for (let v = 1; v < height - 1; v++) {
    for (let u = 1; u < width - 1; u++) {
      const i = v * width + u
      const z = data[i]
      const zl = data[i - 1]
      const zr = data[i + 1]
      const zu = data[i - width]
      const zd = data[i + width]
      if (z <= 0 || zl <= 0 || zr <= 0 || zu <= 0 || zd <= 0) continue
      const l = point(u - 1, v, zl)
      const r = point(u + 1, v, zr)
      const up = point(u, v - 1, zu)
      const dn = point(u, v + 1, zd)
      const ax = r[0] - l[0]
      const ay = r[1] - l[1]
      const az = r[2] - l[2]
      const bx = dn[0] - up[0]
      const by = dn[1] - up[1]
      const bz = dn[2] - up[2]
      // a x b points away from the camera for x right, y down; flip to face it.
      let nx = -(ay * bz - az * by)
      let ny = -(az * bx - ax * bz)
      let nz = -(ax * by - ay * bx)
      const len = Math.hypot(nx, ny, nz)
      if (len === 0) continue
      nx /= len
      ny /= len
      nz /= len
      normals[i * 3] = nx
      normals[i * 3 + 1] = ny
      normals[i * 3 + 2] = nz
      // Ray from the point back to the camera is -p / |p|.
      const p = point(u, v, z)
      const pl = Math.hypot(p[0], p[1], p[2])
      const cos = -(nx * p[0] + ny * p[1] + nz * p[2]) / pl
      incidence[i] = Math.acos(Math.min(1, Math.max(-1, cos)))
    }
  }
  return { width, height, normals, incidence }
}
