/**
 * Render the fused surface from a camera pose by marching rays through the
 * volume, for the live preview only. Nothing here feeds tracking: the
 * tracker reads the volume directly, and keeping the rendered image out of
 * the pose estimate is deliberate (see docs/research for why).
 *
 * Each ray starts where it enters the volume's box and steps by the stored
 * distance (never less than half a voxel), and stops at the first crossing
 * from positive to negative between two observed samples.
 */

import type { Intrinsics } from '../camera/intrinsics'
import type { Mat4 } from '../math/mat4'
import { sampleSdf } from '../volume/sampling'
import type { TsdfVolume } from '../volume/tsdfVolume'

export interface RaycastImage {
  width: number
  height: number
  /** Depth along the camera axis, metres; 0 where the ray hit nothing. */
  depth: Float32Array
  /** Lambert shading in [0, 1] with the light at the camera; 0 where nothing was hit. */
  shade: Float32Array
}

export function raycast(
  volume: TsdfVolume,
  k: Intrinsics,
  pose: Mat4,
  truncation: number,
): RaycastImage {
  const { grid, tsdf, weight } = volume
  const n = k.width * k.height
  const depth = new Float32Array(n)
  const shade = new Float32Array(n)
  const s = grid.voxelSize
  const lo = grid.origin
  const hi = [0, 1, 2].map((a) => grid.origin[a] + grid.dims[a] * s)
  const m = pose
  const ox = m[12]
  const oy = m[13]
  const oz = m[14]
  for (let v = 0; v < k.height; v++) {
    for (let u = 0; u < k.width; u++) {
      const cx = (u - k.cx) / k.fx
      const cy = (v - k.cy) / k.fy
      // Ray direction for unit camera-z, so t is depth along the camera axis.
      const dx = m[0] * cx + m[4] * cy + m[8]
      const dy = m[1] * cx + m[5] * cy + m[9]
      const dz = m[2] * cx + m[6] * cy + m[10]
      const span = boxSpan([ox, oy, oz], [dx, dy, dz], lo, hi)
      if (!span) continue
      const scale = Math.hypot(dx, dy, dz)
      let t = span[0] + s / scale
      let previous: number | null = null
      let previousT = t
      while (t < span[1]) {
        const sample = sampleSdf(
          grid,
          tsdf,
          weight,
          truncation,
          ox + dx * t,
          oy + dy * t,
          oz + dz * t,
        )
        if (!sample) {
          previous = null
          t += s / scale
          continue
        }
        const d = sample.distance
        if (previous !== null && previous > 0 && d <= 0) {
          const hit = previousT + ((t - previousT) * previous) / (previous - d)
          const at = sampleSdf(
            grid,
            tsdf,
            weight,
            truncation,
            ox + dx * hit,
            oy + dy * hit,
            oz + dz * hit,
          )
          depth[v * k.width + u] = hit
          if (at) {
            const [gx, gy, gz] = at.gradient
            const g = Math.hypot(gx, gy, gz)
            if (g > 0)
              shade[v * k.width + u] = Math.max(0, -(gx * dx + gy * dy + gz * dz) / (g * scale))
          }
          break
        }
        previous = d
        previousT = t
        t += Math.max(0.5 * s, d) / scale
      }
    }
  }
  return { width: k.width, height: k.height, depth, shade }
}

/** Entry and exit ray parameters of an axis-aligned box, or null when the ray misses it. */
function boxSpan(
  o: [number, number, number],
  d: [number, number, number],
  lo: readonly number[],
  hi: readonly number[],
): [number, number] | null {
  let enter = 0
  let exit = Infinity
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]) < 1e-12) {
      if (o[a] < lo[a] || o[a] > hi[a]) return null
      continue
    }
    let t0 = (lo[a] - o[a]) / d[a]
    let t1 = (hi[a] - o[a]) / d[a]
    if (t0 > t1) [t0, t1] = [t1, t0]
    enter = Math.max(enter, t0)
    exit = Math.min(exit, t1)
  }
  return enter < exit ? [enter, exit] : null
}
