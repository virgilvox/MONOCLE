/**
 * The CPU reference behind the backend interface: the same steps, in the
 * same order, as the GPU engine (convert, remove depth edges, crop,
 * confidence, integrate), so sessions replay identically on both.
 */

import { type DepthImage, fromRawDepth } from '../camera/depthImage'
import type { DepthInput } from '../camera/depthInput'
import type { Intrinsics } from '../camera/intrinsics'
import { removeDepthEdges } from '../camera/preprocess'
import type { Mat4 } from '../math/mat4'
import { extractSurfaceNets, type MeshData } from '../mesh/surfaceNets'
import { cropToCylinder } from '../pose/turntable'
import type { GridSpec } from '../volume/grid'
import { type IntegrateOptions, TsdfVolume } from '../volume/tsdfVolume'
import {
  type FusionBackend,
  frameIntrinsics,
  type MeshRequest,
  type TurntableCrop,
} from './backend'

export interface CpuFusionOptions {
  grid: GridSpec
  camera: Intrinsics
  depth: DepthInput
  fuse: IntegrateOptions
}

export class CpuFusion implements FusionBackend {
  readonly grid: GridSpec
  readonly camera: Intrinsics
  readonly volume: TsdfVolume
  /** The last frame as fused: metres, depth edges removed, cropped. */
  lastFrame: DepthImage | null = null
  private readonly options: CpuFusionOptions

  constructor(options: CpuFusionOptions) {
    this.options = options
    this.grid = options.grid
    this.camera = options.camera
    this.volume = new TsdfVolume(options.grid)
  }

  integrate(raw: Uint16Array, pose: Mat4, crop?: TurntableCrop, frameK?: Intrinsics): void {
    const { depth: input, fuse } = this.options
    const k = frameIntrinsics(this.camera, frameK)
    let depth = fromRawDepth(
      raw,
      k.width,
      k.height,
      1 / input.scale,
      input.minDepth,
      input.maxDepth,
    )
    if (input.edges) depth = removeDepthEdges(depth, input.edges.jump, input.edges.slope)
    if (crop) depth = cropToCylinder(depth, k, crop.axis, crop.cylinder)
    this.volume.integrate(depth, k, pose, fuse)
    this.lastFrame = depth
  }

  async extractMesh(request: MeshRequest = {}): Promise<MeshData> {
    return extractSurfaceNets(this.grid, this.volume.tsdf, this.volume.weight, {
      minWeight: request.minWeight ?? 0,
      crop: request.crop,
    })
  }

  reset(): void {
    this.volume.reset()
    this.lastFrame = null
  }

  destroy(): void {}
}
