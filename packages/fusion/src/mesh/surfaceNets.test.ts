import { describe, expect, it } from 'vitest'
import { cubeAround, type GridSpec, voxelCount } from '../volume/grid'
import { extractSurfaceNets, type MeshData } from './surfaceNets'

/** A volume filled from an exact SDF, every voxel observed. */
function analyticVolume(
  grid: GridSpec,
  sdf: (x: number, y: number, z: number) => number,
  truncation: number,
) {
  const tsdf = new Float32Array(voxelCount(grid))
  const weight = new Float32Array(voxelCount(grid)).fill(1)
  const [nx, ny, nz] = grid.dims
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const x = grid.origin[0] + (i + 0.5) * grid.voxelSize
        const y = grid.origin[1] + (j + 0.5) * grid.voxelSize
        const z = grid.origin[2] + (k + 0.5) * grid.voxelSize
        tsdf[(k * ny + j) * nx + i] = Math.max(-1, Math.min(1, sdf(x, y, z) / truncation))
      }
    }
  }
  return { tsdf, weight }
}

function signedVolume(mesh: MeshData): number {
  const p = mesh.positions
  let v = 0
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = mesh.indices[t] * 3
    const b = mesh.indices[t + 1] * 3
    const c = mesh.indices[t + 2] * 3
    v +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
  }
  return v / 6
}

/** Every undirected edge used by exactly two triangles, in opposite directions. */
function isClosedManifold(mesh: MeshData): boolean {
  const edges = new Map<string, number>()
  for (let t = 0; t < mesh.indices.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = mesh.indices[t + e]
      const b = mesh.indices[t + ((e + 1) % 3)]
      const key = `${a},${b}`
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
  }
  for (const [key, count] of edges) {
    const [a, b] = key.split(',')
    if (count !== 1 || edges.get(`${b},${a}`) !== 1) return false
  }
  return true
}

describe('surface nets', () => {
  const r = 0.05
  const grid = cubeAround([0, 0, 0], 0.16, 64)
  const { tsdf, weight } = analyticVolume(grid, (x, y, z) => Math.hypot(x, y, z) - r, 0.01)
  const mesh = extractSurfaceNets(grid, tsdf, weight)

  it('puts every vertex on the surface to within a fraction of a voxel', () => {
    let worst = 0
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const d = Math.abs(
        Math.hypot(mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]) - r,
      )
      worst = Math.max(worst, d)
    }
    expect(mesh.positions.length).toBeGreaterThan(0)
    expect(worst).toBeLessThan(0.25 * grid.voxelSize)
  })

  it('gives a closed mesh facing outward with the sphere volume', () => {
    expect(isClosedManifold(mesh)).toBe(true)
    const volume = signedVolume(mesh)
    expect(volume).toBeGreaterThan(0)
    expect(Math.abs(volume / ((4 / 3) * Math.PI * r ** 3) - 1)).toBeLessThan(0.02)
  })

  it('leaves unobserved voxels out', () => {
    const partial = Float32Array.from(weight)
    // Unobserve the half-space x > 0.
    const [nx, ny, nz] = grid.dims
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = nx / 2; i < nx; i++) partial[(k * ny + j) * nx + i] = 0
    const half = extractSurfaceNets(grid, tsdf, partial)
    for (let i = 0; i < half.positions.length; i += 3)
      expect(half.positions[i]).toBeLessThan(grid.voxelSize)
    expect(half.indices.length).toBeLessThan(mesh.indices.length * 0.6)
  })

  it('crops to a box', () => {
    const cropped = extractSurfaceNets(grid, tsdf, weight, {
      minWeight: 0,
      crop: { min: [-1, -1, 0], max: [1, 1, 1] },
    })
    for (let i = 2; i < cropped.positions.length; i += 3)
      expect(cropped.positions[i]).toBeGreaterThanOrEqual(0)
  })

  it('finds nothing in an empty volume', () => {
    const empty = extractSurfaceNets(grid, new Float32Array(voxelCount(grid)).fill(1), weight)
    expect(empty.positions.length).toBe(0)
    expect(empty.indices.length).toBe(0)
  })
})
