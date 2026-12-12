/**
 * Mesh the zero level of a TSDF by naive surface nets (Gibson 1998).
 *
 * Every grid cell (eight neighbouring voxels) that the surface passes through
 * gets one vertex, at the mean of the points where the surface crosses its
 * edges. Every voxel edge the surface crosses becomes a quad joining the four
 * cells around it, wound so its normal points from inside (negative) to
 * outside. Compared with marching cubes it needs no case tables and gives
 * fewer, better-shaped triangles; vertices sit inside their cells, so the
 * mesh never leaves the voxel band.
 *
 * Only two layers of cell indices are kept, so memory stays O(nx * ny) on top
 * of the volume itself.
 */

import type { GridSpec } from '../volume/grid'

export interface MeshData {
  /** xyz per vertex, metres, in the volume's frame. */
  positions: Float32Array
  /** Three vertex indices per triangle. */
  indices: Uint32Array
  /** RGB per vertex, when the volume kept colour. */
  colors?: Uint8Array
}

export interface ExtractOptions {
  /** Voxels with less weight count as unobserved. */
  minWeight: number
  /** Keep only cells whose centre lies in this world box, [min, max]. */
  crop?: { min: [number, number, number]; max: [number, number, number] }
}

const CORNERS: [number, number, number][] = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [1, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [0, 1, 1],
  [1, 1, 1],
]
// The 12 cell edges as pairs of corner numbers.
const EDGES: [number, number][] = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7],
  [0, 2],
  [1, 3],
  [4, 6],
  [5, 7],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
]

export function extractSurfaceNets(
  grid: GridSpec,
  tsdf: Float32Array,
  weight: Float32Array,
  options: ExtractOptions = { minWeight: 0 },
): MeshData {
  const [nx, ny, nz] = grid.dims
  const cx = nx - 1
  const cy = ny - 1
  const s = grid.voxelSize
  const [ox, oy, oz] = grid.origin
  const positions: number[] = []
  const indices: number[] = []
  let previous = new Int32Array(cx * cy).fill(-1)
  let current = new Int32Array(cx * cy).fill(-1)
  const values = new Float32Array(8)
  const crop = options.crop

  const voxel = (i: number, j: number, k: number): number => (k * ny + j) * nx + i
  const observed = (n: number): boolean => weight[n] > options.minWeight

  for (let k = 0; k < nz; k++) {
    // Cell layer k (cells whose lowest corner is at voxel z index k).
    current.fill(-1)
    if (k < nz - 1) {
      for (let j = 0; j < cy; j++) {
        for (let i = 0; i < cx; i++) {
          let inside = 0
          let ok = true
          for (let c = 0; c < 8; c++) {
            const n = voxel(i + CORNERS[c][0], j + CORNERS[c][1], k + CORNERS[c][2])
            if (!observed(n)) {
              ok = false
              break
            }
            values[c] = tsdf[n]
            if (tsdf[n] < 0) inside++
          }
          if (!ok || inside === 0 || inside === 8) continue
          let sx = 0
          let sy = 0
          let sz = 0
          let count = 0
          for (const [a, b] of EDGES) {
            const va = values[a]
            const vb = values[b]
            if (va < 0 === vb < 0) continue
            const t = va / (va - vb)
            sx += CORNERS[a][0] + t * (CORNERS[b][0] - CORNERS[a][0])
            sy += CORNERS[a][1] + t * (CORNERS[b][1] - CORNERS[a][1])
            sz += CORNERS[a][2] + t * (CORNERS[b][2] - CORNERS[a][2])
            count++
          }
          const px = ox + (i + 0.5 + sx / count) * s
          const py = oy + (j + 0.5 + sy / count) * s
          const pz = oz + (k + 0.5 + sz / count) * s
          if (crop && !insideBox(crop, px, py, pz)) continue
          current[j * cx + i] = positions.length / 3
          positions.push(px, py, pz)
        }
      }
    }

    // Faces for the voxel edges at z index k.
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const a = voxel(i, j, k)
        if (!observed(a)) continue
        const negative = tsdf[a] < 0
        // Edge along x: cells (i, j-1..j) in layers k-1..k.
        if (i + 1 < nx && j >= 1 && j < cy && k >= 1 && k < nz - 1) {
          const b = voxel(i + 1, j, k)
          if (observed(b) && negative !== tsdf[b] < 0) {
            quad(
              previous[(j - 1) * cx + i],
              previous[j * cx + i],
              current[j * cx + i],
              current[(j - 1) * cx + i],
              negative,
            )
          }
        }
        // Edge along y: cells (i-1..i, j) in layers k-1..k; quad order runs z then x.
        if (j + 1 < ny && i >= 1 && i < cx && k >= 1 && k < nz - 1) {
          const b = voxel(i, j + 1, k)
          if (observed(b) && negative !== tsdf[b] < 0) {
            quad(
              previous[j * cx + i - 1],
              current[j * cx + i - 1],
              current[j * cx + i],
              previous[j * cx + i],
              negative,
            )
          }
        }
        // Edge along z: cells (i-1..i, j-1..j) in layer k.
        if (k + 1 < nz && i >= 1 && i < cx && j >= 1 && j < cy) {
          const b = voxel(i, j, k + 1)
          if (observed(b) && negative !== tsdf[b] < 0) {
            quad(
              current[(j - 1) * cx + i - 1],
              current[(j - 1) * cx + i],
              current[j * cx + i],
              current[j * cx + i - 1],
              negative,
            )
          }
        }
      }
    }
    const swap = previous
    previous = current
    current = swap
  }

  /** Two triangles for cells a, b, c, d in order; flipped when the edge starts outside. */
  function quad(a: number, b: number, c: number, d: number, startsInside: boolean): void {
    if (a < 0 || b < 0 || c < 0 || d < 0) return
    if (startsInside) indices.push(a, b, c, a, c, d)
    else indices.push(a, c, b, a, d, c)
  }

  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }
}

function insideBox(
  box: { min: [number, number, number]; max: [number, number, number] },
  x: number,
  y: number,
  z: number,
): boolean {
  return (
    x >= box.min[0] &&
    x <= box.max[0] &&
    y >= box.min[1] &&
    y <= box.max[1] &&
    z >= box.min[2] &&
    z <= box.max[2]
  )
}
