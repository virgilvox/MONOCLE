/**
 * Analytic scenes for tests and benchmarks: shapes with exact signed distance
 * functions, rendered to depth images by sphere tracing from any pose. A test
 * knows the true pose of every frame and the true surface, so tracking and
 * fusion error is measured, not judged by eye.
 */

import type { DepthImage } from '../camera/depthImage'
import type { Intrinsics } from '../camera/intrinsics'
import { createDepthImage } from '../camera/depthImage'
import { identity, type Mat4 } from '../math/mat4'

export type Sdf = (x: number, y: number, z: number) => number

export function sphere(cx: number, cy: number, cz: number, r: number): Sdf {
  return (x, y, z) => Math.hypot(x - cx, y - cy, z - cz) - r
}

/** An axis-aligned box with centre c and half extents h. */
export function box(c: [number, number, number], h: [number, number, number]): Sdf {
  return (x, y, z) => {
    const qx = Math.abs(x - c[0]) - h[0]
    const qy = Math.abs(y - c[1]) - h[1]
    const qz = Math.abs(z - c[2]) - h[2]
    const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0))
    return outside + Math.min(Math.max(qx, qy, qz), 0)
  }
}

/** The half-space below a plane: n . p <= d is solid (n is a unit normal). */
export function plane(n: [number, number, number], d: number): Sdf {
  return (x, y, z) => n[0] * x + n[1] * y + n[2] * z - d
}

/** A solid cylinder about the vertical (y) axis through `c`, radius r, half height h. */
export function cylinderY(c: [number, number, number], r: number, h: number): Sdf {
  return (x, y, z) => {
    const dr = Math.hypot(x - c[0], z - c[2]) - r
    const dy = Math.abs(y - c[1]) - h
    return Math.min(Math.max(dr, dy), 0) + Math.hypot(Math.max(dr, 0), Math.max(dy, 0))
  }
}

/** `sdf` turned by `radians` about the vertical line through `point`, anticlockwise seen from above. */
export function turnedAboutY(sdf: Sdf, point: [number, number, number], radians: number): Sdf {
  // Up is -y, so anticlockwise from above is a rotation by -radians about +y.
  // Sample the unturned scene at the point rotated back.
  const c = Math.cos(radians)
  const s = Math.sin(radians)
  return (x, y, z) => {
    const dx = x - point[0]
    const dz = z - point[2]
    return sdf(point[0] + c * dx + s * dz, y, point[2] - s * dx + c * dz)
  }
}

export function union(...parts: Sdf[]): Sdf {
  return (x, y, z) => {
    let d = Infinity
    for (const p of parts) d = Math.min(d, p(x, y, z))
    return d
  }
}

/**
 * A small still life about 0.8 m from the world origin along +z: a box and a
 * sphere resting on a table. Camera y points down, so the table top is the
 * plane y = 0.1 with solid below it (larger y). Not symmetric, so every pose
 * is observable.
 */
export function tabletopScene(): Sdf {
  return union(
    box([0, 0.04, 0.8], [0.06, 0.06, 0.05]),
    sphere(0.09, 0.055, 0.82, 0.045),
    box([-0.07, 0.07, 0.76], [0.02, 0.03, 0.02]),
    plane([0, -1, 0], -0.1),
  )
}

/**
 * The pose of a camera at `eye` looking at `target` (camera to world). Camera
 * axes follow the depth sensors: x right, y down, z forward. `up` is the
 * world's up direction (for the scenes here, -y).
 */
export function lookAt(
  eye: [number, number, number],
  target: [number, number, number],
  up: [number, number, number] = [0, -1, 0],
): Mat4 {
  const f = normalize(sub(target, eye))
  const x = normalize(cross(f, up))
  const y = cross(f, x)
  const m = identity()
  for (let r = 0; r < 3; r++) {
    m[r] = x[r]
    m[4 + r] = y[r]
    m[8 + r] = f[r]
    m[12 + r] = eye[r]
  }
  return m
}

/**
 * A camera on a circle of `radius` around the scene's object, `height`
 * metres above the table and looking at the object, at `angle` radians.
 */
export function orbitPose(angle: number, radius = 0.7, height = 0.4): Mat4 {
  const c = TABLETOP_CENTRE
  return lookAt(
    [c[0] + radius * Math.sin(angle), c[1] - height, c[2] - radius * Math.cos(angle)],
    c,
  )
}

/** The point the tabletop scene's object sits around. */
export const TABLETOP_CENTRE: [number, number, number] = [0, 0.04, 0.8]

/** Depth image of `scene` seen from `pose` (camera to world), 0 where nothing is hit. */
export function renderDepth(
  scene: Sdf,
  k: Intrinsics,
  pose: Mat4,
  options: { near?: number; far?: number } = {},
): DepthImage {
  const near = options.near ?? 0.1
  const far = options.far ?? 4
  const out = createDepthImage(k.width, k.height)
  const m = pose
  for (let v = 0; v < k.height; v++) {
    for (let u = 0; u < k.width; u++) {
      const dx = (u - k.cx) / k.fx
      const dy = (v - k.cy) / k.fy
      const len = Math.hypot(dx, dy, 1)
      // Unit ray in camera space, then world space.
      const cx = dx / len
      const cy = dy / len
      const cz = 1 / len
      const rx = m[0] * cx + m[4] * cy + m[8] * cz
      const ry = m[1] * cx + m[5] * cy + m[9] * cz
      const rz = m[2] * cx + m[6] * cy + m[10] * cz
      let t = near
      for (let step = 0; step < 256 && t < far; step++) {
        const d = scene(m[12] + rx * t, m[13] + ry * t, m[14] + rz * t)
        if (d < 1e-6) {
          out.data[v * k.width + u] = t * cz
          break
        }
        t += d
      }
    }
  }
  return out
}

/** A small Kinect-like pinhole at `width` x `height`, for fast tests. */
export function testCamera(width = 160, height = 120): Intrinsics {
  const f = (525 * width) / 640
  return { fx: f, fy: f, cx: width / 2 - 0.5, cy: height / 2 - 0.5, width, height }
}

type V3 = [number, number, number]
function sub(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function normalize(a: V3): V3 {
  const n = Math.hypot(a[0], a[1], a[2])
  return [a[0] / n, a[1] / n, a[2] / n]
}
