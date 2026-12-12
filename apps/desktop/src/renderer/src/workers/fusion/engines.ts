/**
 * The engines the scan hosts drive, on the worker's GPU device, each drawing
 * its preview into the page's canvas.
 *
 * A turntable scan fuses on the GPU, or on the CPU reference where there is
 * no WebGPU: slower, but each stop can wait. A hand-held scan tracks every
 * frame against the volume and needs the GPU, and so does its rebuild,
 * whose fitted volume is several times the live one.
 */

import {
  atLevel,
  CpuFusion,
  DEFAULT_INTEGRATE_OPTIONS,
  type Intrinsics,
  type Mat4,
  raycast,
} from '@monoclejs/fusion'
import {
  DEFAULT_GPU_TRACK_OPTIONS,
  GpuFusion,
  GpuTracker,
  gpuTrackerPort,
} from '@monoclejs/fusion/gpu'
import type { WorkerGpu } from './gpuDevice'
import type { HandheldEngine, HandheldEngineOptions } from './handheldHost'
import type { PreviewCanvas } from './previewCanvas'
import type { RebuildSetup } from './protocol'
import type { RebuildEngine } from './rebuildHost'
import type { TurntableEngine, TurntableEngineOptions } from './turntableHost'

export function turntableEngines(gpu: WorkerGpu, canvas: PreviewCanvas) {
  return async (options: TurntableEngineOptions): Promise<TurntableEngine> => {
    const device = await gpu.device()
    if (device) {
      const engine = await GpuFusion.create(device, options)
      return {
        backend: engine,
        kind: 'gpu',
        preview: (pose, k) =>
          canvas.present(device, engine.renderPreview(pose, k), k.width, k.height),
      }
    }
    const engine = new CpuFusion(options)
    return {
      backend: engine,
      kind: 'cpu',
      preview: (pose, k) => drawCpuPreview(canvas, engine, pose, k, options.fuse.truncation),
    }
  }
}

/**
 * Weight a rebuild's voxels may reach: far past the live cap of 64, so the
 * surface averages every view of it rather than following the latest. The
 * half-float volume stops resolving smaller updates past about this.
 */
const REBUILD_MAX_WEIGHT = 256

export function rebuildEngines(gpu: WorkerGpu) {
  return async (setup: RebuildSetup): Promise<RebuildEngine> => {
    const device = await gpu.device()
    if (!device) throw new Error('Rebuilding a scan needs WebGPU, which is not available here.')
    const fusion = await GpuFusion.create(device, {
      grid: setup.grid,
      camera: setup.camera,
      depth: setup.depth,
      fuse: {
        ...DEFAULT_INTEGRATE_OPTIONS,
        truncation: setup.truncation,
        maxWeight: REBUILD_MAX_WEIGHT,
      },
      colour: setup.colour,
    })
    return {
      integrate: (raw, pose, colour) => fusion.integrate(raw, pose, undefined, undefined, colour),
      mesh: (minWeight) => fusion.extractMesh({ minWeight }),
      destroy: () => fusion.destroy(),
    }
  }
}

export function handheldEngines(gpu: WorkerGpu, canvas: PreviewCanvas) {
  return async (options: HandheldEngineOptions): Promise<HandheldEngine> => {
    const device = await gpu.device()
    if (!device) {
      throw new Error(
        'A hand-held scan tracks the camera on the GPU, and WebGPU is not available here.',
      )
    }
    const fusion = await GpuFusion.create(device, options)
    let tracker: GpuTracker
    try {
      tracker = await GpuTracker.create(fusion.trackingLink(), {
        ...DEFAULT_GPU_TRACK_OPTIONS,
        maxDepth: options.depth.maxDepth,
      })
    } catch (cause) {
      fusion.destroy()
      throw cause
    }
    const k = options.camera
    return {
      tracker: gpuTrackerPort(tracker),
      preview: (pose) => canvas.present(device, fusion.renderPreview(pose, k), k.width, k.height),
      mesh: (minWeight) => fusion.extractMesh({ minWeight }),
      destroy: () => {
        tracker.destroy()
        fusion.destroy()
      },
    }
  }
}

/** Ray-cast the CPU volume at half size and paint it grey. */
function drawCpuPreview(
  canvas: PreviewCanvas,
  engine: CpuFusion,
  pose: Mat4,
  full: Intrinsics,
  truncation: number,
): void {
  const k = atLevel(full, 1)
  const image = raycast(engine.volume, k, pose, truncation)
  const pixels = new Uint8ClampedArray(k.width * k.height * 4)
  for (let i = 0; i < image.shade.length; i++) {
    const grey = image.depth[i]! > 0 ? Math.round(40 + 200 * image.shade[i]!) : 0
    pixels[i * 4] = grey
    pixels[i * 4 + 1] = grey
    pixels[i * 4 + 2] = grey
    pixels[i * 4 + 3] = 255
  }
  canvas.draw(pixels, k.width, k.height)
}
