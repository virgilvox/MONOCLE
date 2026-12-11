/**
 * Times the live steps at production size, for the plan's frame budget:
 * integrate (upload, convert, edges, confidence, fuse), the preview raycast,
 * and a full mesh extraction with read back.
 */

import type { Intrinsics } from '../../camera/intrinsics'
import {
  orbitPose,
  renderDepth,
  tabletopScene,
  TABLETOP_CENTRE,
  testCamera,
} from '../../testing/scenes'
import { cubeAround } from '../../volume/grid'
import { DEFAULT_INTEGRATE_OPTIONS } from '../../volume/tsdfVolume'
import { GpuFusion } from '../gpuFusion'
import { DEFAULT_DEPTH_INPUT } from '../../camera/depthInput'
import { stats, type Stats } from './compare'

export interface BenchOptions {
  dims?: number
  camera?: Intrinsics
  /** Frames to time for each step. */
  repeats?: number
}

export interface BenchReport {
  dims: number
  width: number
  height: number
  /** One frame submitted and waited for, ms. */
  integrateLatency: Stats
  /** `repeats` frames submitted back to back, then waited for, ms per frame. */
  integrateThroughput: number
  previewLatency: Stats
  /** A live frame, integrate then preview, submitted and waited for, ms. */
  frameLatency: Stats
  /** Live frames back to back, then waited for, ms per frame: the sustainable rate. */
  frameThroughput: number
  meshMs: number
  meshVertices: number
  meshTriangles: number
}

export async function benchGpuFusion(
  device: GPUDevice,
  options: BenchOptions = {},
): Promise<BenchReport> {
  const dims = options.dims ?? 256
  const k = options.camera ?? testCamera(640, 480)
  const repeats = options.repeats ?? 30
  const grid = cubeAround(TABLETOP_CENTRE, 0.4, dims)
  const gpu = await GpuFusion.create(device, {
    grid,
    camera: k,
    depth: { ...DEFAULT_DEPTH_INPUT, minDepth: 0.1 },
    fuse: DEFAULT_INTEGRATE_OPTIONS,
  })
  try {
    const pose = orbitPose(0)
    const truth = renderDepth(tabletopScene(), k, pose)
    const raw = Uint16Array.from(truth.data, (z) => Math.round(z * 1000))
    const wait = () => device.queue.onSubmittedWorkDone()

    // Warm up pipelines and caches.
    gpu.integrate(raw, pose)
    gpu.renderPreview(pose, k)
    await wait()

    const integrate: number[] = []
    for (let i = 0; i < repeats; i++) {
      const t0 = performance.now()
      gpu.integrate(raw, pose)
      await wait()
      integrate.push(performance.now() - t0)
    }
    const t0 = performance.now()
    for (let i = 0; i < repeats; i++) gpu.integrate(raw, pose)
    await wait()
    const throughput = (performance.now() - t0) / repeats

    const preview: number[] = []
    for (let i = 0; i < repeats; i++) {
      const view = orbitPose((0.5 * i) / repeats)
      const t1 = performance.now()
      gpu.renderPreview(view, k)
      await wait()
      preview.push(performance.now() - t1)
    }

    const frame: number[] = []
    for (let i = 0; i < repeats; i++) {
      const t1 = performance.now()
      gpu.integrate(raw, pose)
      gpu.renderPreview(pose, k)
      await wait()
      frame.push(performance.now() - t1)
    }
    const t3 = performance.now()
    for (let i = 0; i < repeats; i++) {
      gpu.integrate(raw, pose)
      gpu.renderPreview(pose, k)
    }
    await wait()
    const frameThroughput = (performance.now() - t3) / repeats

    await gpu.extractMesh()
    const t2 = performance.now()
    const mesh = await gpu.extractMesh()
    const meshMs = performance.now() - t2

    return {
      dims,
      width: k.width,
      height: k.height,
      integrateLatency: stats(integrate),
      integrateThroughput: throughput,
      previewLatency: stats(preview),
      frameLatency: stats(frame),
      frameThroughput,
      meshMs,
      meshVertices: mesh.positions.length / 3,
      meshTriangles: mesh.indices.length / 3,
    }
  } finally {
    gpu.destroy()
  }
}
