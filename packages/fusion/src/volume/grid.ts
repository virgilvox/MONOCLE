/**
 * Where a dense voxel grid sits in the world. Voxel (i, j, k) has its centre
 * at `origin + (index + 0.5) * voxelSize`; values are stored x fastest, then
 * y, then z, the order the GPU kernels use.
 */
export interface GridSpec {
  /** World position of the grid's minimum corner, metres. */
  origin: [number, number, number]
  /** Edge length of one voxel, metres. */
  voxelSize: number
  dims: [number, number, number]
}

export function voxelCount(grid: GridSpec): number {
  return grid.dims[0] * grid.dims[1] * grid.dims[2]
}

export function voxelIndex(grid: GridSpec, i: number, j: number, k: number): number {
  return (k * grid.dims[1] + j) * grid.dims[0] + i
}

/** A cube of `dim` voxels on a side, `size` metres wide, centred on `centre`. */
export function cubeAround(centre: [number, number, number], size: number, dim: number): GridSpec {
  const half = size / 2
  return {
    origin: [centre[0] - half, centre[1] - half, centre[2] - half],
    voxelSize: size / dim,
    dims: [dim, dim, dim],
  }
}

/** The world-space centre of the grid. */
export function gridCentre(grid: GridSpec): [number, number, number] {
  return [0, 1, 2].map((a) => grid.origin[a] + (grid.dims[a] * grid.voxelSize) / 2) as [
    number,
    number,
    number,
  ]
}
