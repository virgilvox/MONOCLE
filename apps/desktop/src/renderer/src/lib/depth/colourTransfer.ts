/**
 * Colour for a surface rebuilt without it. A hand-held scan is fused again
 * from its depth recording at a finer voxel; when the colour came from the
 * depth camera's separate webcam it is not in that recording, so each
 * rebuilt vertex takes the colour of the nearest vertex of the live surface,
 * which was fused with it. Both surfaces are in the same frame.
 */

import type { MeshData } from '@monoclejs/fusion'

/** A rebuilt vertex further than this from every live vertex stays grey. */
export const MAX_DISTANCE = 0.03
const GREY = 128

/** `rebuilt` with colours from `live`; `rebuilt` as it is when it has its
 * own colour or `live` has none. */
export function withColourFrom(rebuilt: MeshData, live: MeshData): MeshData {
  if (rebuilt.colors || !live.colors || live.positions.length === 0) return rebuilt
  const cell = MAX_DISTANCE
  const grid = new Map<string, number[]>()
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`
  const p = live.positions
  for (let i = 0; i < p.length / 3; i++) {
    const k = key(
      Math.floor(p[3 * i]! / cell),
      Math.floor(p[3 * i + 1]! / cell),
      Math.floor(p[3 * i + 2]! / cell),
    )
    const bucket = grid.get(k)
    if (bucket) bucket.push(i)
    else grid.set(k, [i])
  }
  const q = rebuilt.positions
  const colors = new Uint8Array(q.length).fill(GREY)
  for (let v = 0; v < q.length / 3; v++) {
    const x = q[3 * v]!
    const y = q[3 * v + 1]!
    const z = q[3 * v + 2]!
    const cx = Math.floor(x / cell)
    const cy = Math.floor(y / cell)
    const cz = Math.floor(z / cell)
    let best = -1
    let bestDistance = MAX_DISTANCE * MAX_DISTANCE
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const i of grid.get(key(cx + dx, cy + dy, cz + dz)) ?? []) {
            const ex = p[3 * i]! - x
            const ey = p[3 * i + 1]! - y
            const ez = p[3 * i + 2]! - z
            const distance = ex * ex + ey * ey + ez * ez
            if (distance <= bestDistance) {
              bestDistance = distance
              best = i
            }
          }
        }
      }
    }
    if (best >= 0) colors.set(live.colors.subarray(3 * best, 3 * best + 3), 3 * v)
  }
  return { ...rebuilt, colors }
}
