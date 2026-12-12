/**
 * Measures of how far two results of the same fusion step differ: one from
 * the CPU reference, one from the GPU. Pure functions, so they are tested in
 * Node and the GPU self-test only gathers the arrays.
 */

import type { MeshData } from '../../mesh/surfaceNets'

export interface Stats {
  count: number
  mean: number
  p99: number
  max: number
}

export function stats(values: ArrayLike<number>): Stats {
  const n = values.length
  if (n === 0) return { count: 0, mean: 0, p99: 0, max: 0 }
  const sorted = Float64Array.from(values).sort()
  let sum = 0
  for (let i = 0; i < n; i++) sum += sorted[i]
  return {
    count: n,
    mean: sum / n,
    p99: sorted[Math.min(n - 1, Math.floor(n * 0.99))],
    max: sorted[n - 1],
  }
}

export interface VolumeLike {
  tsdf: Float32Array
  weight: Float32Array
}

export interface VolumeComparison {
  /** Voxels observed by one side only, as a share of those observed by either. */
  observedMismatch: number
  /** |tsdf difference| over voxels both observed (normalised units). */
  tsdf: Stats
  /** |weight difference| / reference weight over voxels both observed. */
  weightRelative: Stats
}

export function compareVolumes(reference: VolumeLike, test: VolumeLike): VolumeComparison {
  const n = reference.tsdf.length
  if (test.tsdf.length !== n) throw new Error('volumes differ in size')
  let either = 0
  let one = 0
  const tsdf: number[] = []
  const weight: number[] = []
  for (let i = 0; i < n; i++) {
    const a = reference.weight[i] > 0
    const b = test.weight[i] > 0
    if (a || b) either++
    if (a !== b) one++
    if (a && b) {
      tsdf.push(Math.abs(reference.tsdf[i] - test.tsdf[i]))
      weight.push(Math.abs(reference.weight[i] - test.weight[i]) / reference.weight[i])
    }
  }
  return {
    observedMismatch: either ? one / either : 0,
    tsdf: stats(tsdf),
    weightRelative: stats(weight),
  }
}

export interface ImageComparison {
  /** Pixels valid (> 0) in one image only, as a share of those valid in either. */
  maskMismatch: number
  /** |difference| over pixels valid in both. */
  diff: Stats
}

export function compareImages(reference: Float32Array, test: Float32Array): ImageComparison {
  if (reference.length !== test.length) throw new Error('images differ in size')
  let either = 0
  let one = 0
  const diff: number[] = []
  for (let i = 0; i < reference.length; i++) {
    const a = reference[i] > 0
    const b = test[i] > 0
    if (a || b) either++
    if (a !== b) one++
    if (a && b) diff.push(Math.abs(reference[i] - test[i]))
  }
  return { maskMismatch: either ? one / either : 0, diff: stats(diff) }
}

/**
 * For every point of `from`, the distance to the nearest point of `to`, using
 * a hash grid of `cell` metres (pick about the voxel size; matches farther
 * than one cell report the one-cell search's best or Infinity).
 */
export function nearestDistances(from: Float32Array, to: Float32Array, cell: number): Stats {
  const buckets = new Map<string, number[]>()
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`
  for (let i = 0; i < to.length; i += 3) {
    const k = key(
      Math.floor(to[i] / cell),
      Math.floor(to[i + 1] / cell),
      Math.floor(to[i + 2] / cell),
    )
    const list = buckets.get(k)
    if (list) list.push(i)
    else buckets.set(k, [i])
  }
  const out = new Float64Array(from.length / 3)
  for (let p = 0; p < from.length; p += 3) {
    const x = from[p]
    const y = from[p + 1]
    const z = from[p + 2]
    const bx = Math.floor(x / cell)
    const by = Math.floor(y / cell)
    const bz = Math.floor(z / cell)
    let best = Infinity
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const list = buckets.get(key(bx + dx, by + dy, bz + dz))
          if (!list) continue
          for (const q of list) {
            const d = Math.hypot(to[q] - x, to[q + 1] - y, to[q + 2] - z)
            if (d < best) best = d
          }
        }
      }
    }
    out[p / 3] = best
  }
  return stats(out)
}

/**
 * Total triangle area and the area-weighted normal sum. Two meshes of the
 * same surface agree on both; a mesh wound the other way has the normal
 * negated.
 */
export function areaAndNormal(mesh: MeshData): { area: number; normal: [number, number, number] } {
  const { positions: p, indices } = mesh
  let area = 0
  const normal: [number, number, number] = [0, 0, 0]
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3
    const b = indices[t + 1] * 3
    const c = indices[t + 2] * 3
    const ux = p[b] - p[a]
    const uy = p[b + 1] - p[a + 1]
    const uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a]
    const vy = p[c + 1] - p[a + 1]
    const vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    area += Math.hypot(nx, ny, nz) / 2
    normal[0] += nx / 2
    normal[1] += ny / 2
    normal[2] += nz / 2
  }
  return { area, normal }
}

/** True when every index points at a vertex. */
export function indicesInRange(mesh: MeshData): boolean {
  const n = mesh.positions.length / 3
  for (const i of mesh.indices) if (i >= n) return false
  return true
}

/**
 * How far a mesh's vertex colours are from the true colour at each vertex:
 * per vertex the largest channel difference, in levels of 255. A mesh
 * without colours has none to measure.
 */
export function vertexColourError(
  mesh: MeshData,
  truth: (x: number, y: number, z: number) => [number, number, number],
): Stats {
  const colors = mesh.colors
  if (!colors) return stats([])
  const p = mesh.positions
  const errors = new Float64Array(p.length / 3)
  for (let i = 0; i < errors.length; i++) {
    const want = truth(p[i * 3], p[i * 3 + 1], p[i * 3 + 2])
    errors[i] = Math.max(...want.map((c, j) => Math.abs(c - colors[i * 3 + j])))
  }
  return stats(errors)
}
