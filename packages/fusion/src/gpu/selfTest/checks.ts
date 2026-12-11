/**
 * The self-test's limits and the checks every scenario runs: the last frame
 * after preprocessing, the fused volume, and the mesh.
 */

import type { DepthImage } from '../../camera/depthImage'
import type { Intrinsics } from '../../camera/intrinsics'
import type { Vec3 } from '../../math/mat4'
import { extractSurfaceNets, type MeshData } from '../../mesh/surfaceNets'
import type { GridSpec } from '../../volume/grid'
import { pixelConfidence, type WeightModel } from '../../volume/weights'
import {
  areaAndNormal,
  compareImages,
  compareVolumes,
  indicesInRange,
  nearestDistances,
  type VolumeLike,
} from './compare'

export interface SelfTestCheck {
  name: string
  value: number
  limit: number
  passed: boolean
}

/**
 * Limits. The GPU stores each voxel as two half floats, so distances carry
 * about 3 significant digits (half a step is 2.4e-4 just under 0.5 and
 * 4.9e-4 just under 1), which bounds the p99. The GPU projects voxels in
 * f32 where the CPU uses f64, so a voxel that projects within a few ulps of
 * a pixel boundary can read the next pixel: a handful of large differences
 * that the max shows and the p99 ignores.
 *
 * Measured on an M1 (128^3, 8 views): observed mismatch 2.3e-6, mean 1.1e-5,
 * p99 2.5e-4, weight 4.6e-4. A deliberate half-pixel rounding bug in
 * integrate gave 2.0e-4, 5.3e-4, 4.9e-3 and 2.7e-2, so every volume limit
 * sits between the two with room for other GPUs' rounding.
 */
export const SELF_TEST_LIMITS = {
  depthDiff: 1e-6,
  confidenceDiff: 1e-3,
  volumeObservedMismatch: 5e-5,
  volumeMeanDiff: 1e-4,
  volumeP99Diff: 1e-3,
  weightMeanRelative: 2e-3,
  meshVertexDistance: 1e-5,
  meshAreaRelative: 1e-4,
  meshNormalRelative: 1e-3,
  /** Mean |true distance| of GPU mesh vertices, as a share of the voxel size. */
  meshTruthVoxels: 0.25,
  previewMaskMismatch: 5e-3,
  previewP99Diff: 5e-4,
} as const

/** Collects checks and plain measurements under a scenario's prefix. */
export class Checker {
  readonly checks: SelfTestCheck[] = []
  readonly info: Record<string, number> = {}

  scope(prefix: string): Scope {
    return {
      check: (name, value, limit) =>
        this.checks.push({ name: `${prefix}: ${name}`, value, limit, passed: value <= limit }),
      note: (name, value) => {
        this.info[`${prefix}: ${name}`] = value
      },
    }
  }
}

export interface Scope {
  check(name: string, value: number, limit: number): void
  note(name: string, value: number): void
}

/** The GPU's last frame (after conversion, edges, crop) and its confidence against the CPU's. */
export function checkFrame(
  scope: Scope,
  cpuDepth: DepthImage,
  gpu: { depth: Float32Array; confidence: Float32Array },
  k: Intrinsics,
  model: WeightModel,
): void {
  const depth = compareImages(cpuDepth.data, gpu.depth)
  scope.check('frame depth max |diff| (m)', depth.diff.max, SELF_TEST_LIMITS.depthDiff)
  scope.check('frame depth mask mismatch', depth.maskMismatch, 0)
  const confidence = compareImages(pixelConfidence(cpuDepth, k, model), gpu.confidence)
  scope.check('frame confidence max |diff|', confidence.diff.max, SELF_TEST_LIMITS.confidenceDiff)
  scope.check('frame confidence mask mismatch', confidence.maskMismatch, 0)
}

export function checkVolume(scope: Scope, cpu: VolumeLike, gpu: VolumeLike): void {
  const v = compareVolumes(cpu, gpu)
  scope.check(
    'volume observed mismatch',
    v.observedMismatch,
    SELF_TEST_LIMITS.volumeObservedMismatch,
  )
  scope.check('volume mean |tsdf diff|', v.tsdf.mean, SELF_TEST_LIMITS.volumeMeanDiff)
  scope.check('volume p99 |tsdf diff|', v.tsdf.p99, SELF_TEST_LIMITS.volumeP99Diff)
  scope.check(
    'volume mean weight diff (relative)',
    v.weightRelative.mean,
    SELF_TEST_LIMITS.weightMeanRelative,
  )
  scope.note('observed voxels', v.tsdf.count)
  scope.note('volume max |tsdf diff|', v.tsdf.max)
}

/**
 * The GPU mesh against the CPU mesh of the same (read back) volume, which
 * must match up to float rounding, then against the true surface.
 */
export function checkMesh(
  scope: Scope,
  grid: GridSpec,
  readBack: VolumeLike,
  gpuMesh: MeshData,
  trueDistance: (p: Vec3) => number,
): void {
  const cpuMesh = extractSurfaceNets(grid, readBack.tsdf, readBack.weight)
  scope.note('mesh vertices', gpuMesh.positions.length / 3)
  scope.note('mesh triangles', gpuMesh.indices.length / 3)
  scope.check('mesh indices out of range', indicesInRange(gpuMesh) ? 0 : 1, 0)
  scope.check(
    'mesh vertex count difference',
    Math.abs(gpuMesh.positions.length - cpuMesh.positions.length) / 3,
    0,
  )
  scope.check(
    'mesh triangle count difference',
    Math.abs(gpuMesh.indices.length - cpuMesh.indices.length) / 3,
    0,
  )
  scope.check(
    'mesh max vertex distance to CPU (m)',
    nearestDistances(gpuMesh.positions, cpuMesh.positions, grid.voxelSize).max,
    SELF_TEST_LIMITS.meshVertexDistance,
  )
  const a = areaAndNormal(gpuMesh)
  const b = areaAndNormal(cpuMesh)
  scope.check(
    'mesh area difference (relative)',
    Math.abs(a.area - b.area) / b.area,
    SELF_TEST_LIMITS.meshAreaRelative,
  )
  const flip = Math.hypot(
    a.normal[0] - b.normal[0],
    a.normal[1] - b.normal[1],
    a.normal[2] - b.normal[2],
  )
  scope.check(
    'mesh winding: normal sum difference (relative)',
    flip / Math.hypot(...b.normal),
    SELF_TEST_LIMITS.meshNormalRelative,
  )
  const p = gpuMesh.positions
  let sum = 0
  for (let i = 0; i < p.length; i += 3) sum += trueDistance([p[i], p[i + 1], p[i + 2]])
  const mean = sum / Math.max(1, p.length / 3)
  scope.note('mesh mean distance to the true surface (mm)', mean * 1000)
  scope.check(
    'mesh mean distance to the true surface (voxels)',
    mean / grid.voxelSize,
    SELF_TEST_LIMITS.meshTruthVoxels,
  )
}
