/**
 * The fusion worker: depth frames arrive here straight from the sensor relay
 * on a MessagePort, off the page's main thread, and are fused on this
 * worker's own GPU device (docs/FUSION-PLAN.md). What to do with them is
 * `FusionHost`; this file adapts it to the worker, the GPU and the preview
 * canvas. Where there is no WebGPU the CPU reference fuses instead: slower,
 * but a turntable scan stops at each angle and can wait.
 *
 * The preview canvas shows the live depth until a scan begins, then the
 * fused surface after each stop.
 *
 * Messages are in `fusion/protocol.ts`. Stream stats go to the page twice a
 * second while frames flow.
 */

import { atLevel, CpuFusion, type Intrinsics, type Mat4, raycast } from '@monoclejs/fusion'
import { GpuFusion } from '@monoclejs/fusion/gpu'
import { paintDepth } from '../lib/depthPreview'
import { FrameStream } from '../lib/frameStream'
import type { DepthFrameMessage, FramePortMessage } from '../../../shared/sensorRelay'
import { type Engine, type EngineOptions, FusionHost } from './fusion/fusionHost'
import type { FusionMethod, FusionReport, FusionRequest } from './fusion/protocol'

const REPORT_MS = 500
/** The live depth is painted at most this often; the sensor sends 30 a second. */
const DEPTH_PAINT_MS = 100
const scope = self as unknown as DedicatedWorkerGlobalScope
let stream: FrameStream | null = null
let timer: ReturnType<typeof setInterval> | null = null
let canvas: OffscreenCanvas | null = null
let gpuContext: GPUCanvasContext | null = null
let gpu: Promise<GPUDevice | null> | null = null
/** The device once asked for: undefined until then, null where there is none. */
let gpuDevice: GPUDevice | null | undefined
let lastDepthPaint = 0

const host = new FusionHost({ createEngine })

function post(report: FusionReport, transfer: Transferable[] = []): void {
  scope.postMessage(report, transfer)
}

function report(): void {
  if (stream) post({ type: 'stats', stats: stream.stats(Date.now()) })
}

/** This worker's GPU device, or null where WebGPU is missing or refuses. */
function device(): Promise<GPUDevice | null> {
  gpu ??= (async () => {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) return null
    // A 256^3 volume and its mesh index are 64 MiB each; ask for what the
    // adapter allows rather than the 128 MiB default binding limit.
    const created = await adapter.requestDevice({
      requiredLimits: {
        maxBufferSize: adapter.limits.maxBufferSize,
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      },
    })
    void created.lost.then(() => {
      gpu = null
      gpuDevice = undefined
      gpuContext = null
    })
    return created
  })().catch(() => null)
  void gpu.then((found) => (gpuDevice = found))
  return gpu
}

async function createEngine(options: EngineOptions): Promise<Engine> {
  const gpuDevice = await device()
  if (gpuDevice) {
    const engine = await GpuFusion.create(gpuDevice, options)
    return {
      backend: engine,
      kind: 'gpu',
      preview: (pose, k) => presentGpu(gpuDevice, engine, pose, k),
    }
  }
  const engine = new CpuFusion(options)
  return {
    backend: engine,
    kind: 'cpu',
    preview: (pose, k) => presentCpu(engine, pose, k, options.fuse.truncation),
  }
}

/** Size the canvas to `width` x `height`; returns it, or null when there is none. */
function sizedCanvas(width: number, height: number): OffscreenCanvas | null {
  if (!canvas) return null
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  return canvas
}

/** The canvas as a WebGPU target that takes copies and writes. */
function webgpuTarget(on: OffscreenCanvas, device: GPUDevice): GPUTexture | null {
  if (!gpuContext) {
    gpuContext = on.getContext('webgpu')
    gpuContext?.configure({
      device,
      // The preview is rgba8unorm; a canvas of the same format takes a copy.
      format: 'rgba8unorm',
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      alphaMode: 'opaque',
    })
  }
  return gpuContext ? gpuContext.getCurrentTexture() : null
}

/** Copy the GPU's preview image into the page's canvas. */
function presentGpu(device: GPUDevice, engine: GpuFusion, pose: Mat4, k: Intrinsics): void {
  const on = sizedCanvas(k.width, k.height)
  if (!on) return
  const image = engine.renderPreview(pose, k)
  const target = webgpuTarget(on, device)
  if (!target) return
  const encoder = device.createCommandEncoder({ label: 'present preview' })
  encoder.copyTextureToTexture({ texture: image }, { texture: target }, [k.width, k.height])
  device.queue.submit([encoder.finish()])
}

/** Ray-cast the CPU volume at half size and paint it grey. */
function presentCpu(engine: CpuFusion, pose: Mat4, full: Intrinsics, truncation: number): void {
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
  drawPixels(pixels, k.width, k.height)
}

/** RGBA pixels into the canvas, through whichever context it has. */
function drawPixels(pixels: Uint8ClampedArray<ArrayBuffer>, width: number, height: number): void {
  const on = sizedCanvas(width, height)
  if (!on || gpuDevice === undefined) return
  if (gpuDevice) {
    const target = webgpuTarget(on, gpuDevice)
    if (!target) return
    gpuDevice.queue.writeTexture({ texture: target }, pixels, { bytesPerRow: width * 4 }, [
      width,
      height,
    ])
    return
  }
  const context = on.getContext('2d')
  context?.putImageData(new ImageData(pixels, width, height), 0, 0)
}

/** The live depth, a few times a second, while no scan is fusing. */
function paintLiveDepth(frame: DepthFrameMessage): void {
  const now = Date.now()
  if (host.showsSurface || !canvas || now - lastDepthPaint < DEPTH_PAINT_MS) return
  lastDepthPaint = now
  const pixels = new Uint8ClampedArray(frame.width * frame.height * 4)
  paintDepth(frame.depth, pixels)
  drawPixels(pixels, frame.width, frame.height)
}

function attachPort(port: MessagePort): void {
  const current = new FrameStream()
  stream = current
  port.onmessage = (message: MessageEvent<FramePortMessage>) => {
    const data = message.data
    const frame = current.take(data, Date.now())
    if (data.type === 'meta') host.onMeta(data.meta)
    else if (frame) {
      host.onFrame(frame)
      paintLiveDepth(frame)
    } else if (data.type === 'end') {
      host.onEnd()
      report()
      port.close()
      // A newer stream may already have replaced this one; leave its timer.
      if (stream === current && timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }
  }
  port.start()
  if (timer === null) timer = setInterval(report, REPORT_MS)
}

/** The buffers of a mesh result, moved to the page rather than copied. */
function transferables(value: unknown): Transferable[] {
  if (!value || typeof value !== 'object') return []
  const { positions, indices } = value as { positions?: unknown; indices?: unknown }
  return positions instanceof Float32Array && indices instanceof Uint32Array
    ? [positions.buffer, indices.buffer]
    : []
}

async function answer(id: number, method: FusionMethod, params: unknown): Promise<void> {
  try {
    const value = await host.call(method, params)
    post({ type: 'result', id, value }, transferables(value))
  } catch (cause) {
    post({ type: 'failed', id, message: cause instanceof Error ? cause.message : String(cause) })
  }
}

scope.onmessage = (event: MessageEvent<FusionRequest>) => {
  const message = event.data
  if (message?.type === 'port') attachPort(message.port)
  else if (message?.type === 'canvas') {
    canvas = message.canvas
    gpuContext = null
    // The canvas takes a WebGPU or a 2D context for good: settle which first.
    void device()
  } else if (message?.type === 'call') void answer(message.id, message.method, message.params)
}
