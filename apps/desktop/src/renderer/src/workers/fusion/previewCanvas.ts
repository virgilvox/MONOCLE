/**
 * The page's preview canvas, which the worker owns as an OffscreenCanvas.
 * It takes a WebGPU context where there is a device and a 2D context where
 * there is none, and keeps it: a canvas never changes its kind of context.
 */

import type { WorkerGpu } from './gpuDevice'

export class PreviewCanvas {
  private canvas: OffscreenCanvas | null = null
  private context: GPUCanvasContext | null = null

  constructor(private readonly gpu: WorkerGpu) {
    gpu.onLost(() => (this.context = null))
  }

  get attached(): boolean {
    return this.canvas !== null
  }

  attach(canvas: OffscreenCanvas): void {
    this.canvas = canvas
    this.context = null
    // Settle which kind of context the canvas will take before drawing.
    void this.gpu.device()
  }

  /** Copy an rgba8unorm texture of `width` x `height` into the canvas. */
  present(device: GPUDevice, texture: GPUTexture, width: number, height: number): void {
    const target = this.webgpuTarget(width, height, device)
    if (!target) return
    const encoder = device.createCommandEncoder({ label: 'present preview' })
    encoder.copyTextureToTexture({ texture }, { texture: target }, [width, height])
    device.queue.submit([encoder.finish()])
  }

  /** RGBA pixels into the canvas, through whichever context it has. */
  draw(pixels: Uint8ClampedArray<ArrayBuffer>, width: number, height: number): void {
    const device = this.gpu.known
    if (device === undefined) return
    if (device) {
      const target = this.webgpuTarget(width, height, device)
      if (!target) return
      device.queue.writeTexture({ texture: target }, pixels, { bytesPerRow: width * 4 }, [
        width,
        height,
      ])
      return
    }
    const canvas = this.sized(width, height)
    canvas?.getContext('2d')?.putImageData(new ImageData(pixels, width, height), 0, 0)
  }

  private sized(width: number, height: number): OffscreenCanvas | null {
    const canvas = this.canvas
    if (!canvas) return null
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    return canvas
  }

  /** The canvas as a WebGPU target that takes copies and writes. */
  private webgpuTarget(width: number, height: number, device: GPUDevice): GPUTexture | null {
    const canvas = this.sized(width, height)
    if (!canvas) return null
    if (!this.context) {
      this.context = canvas.getContext('webgpu')
      this.context?.configure({
        device,
        // The preview is rgba8unorm; a canvas of the same format takes a copy.
        format: 'rgba8unorm',
        usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
        alphaMode: 'opaque',
      })
    }
    return this.context ? this.context.getCurrentTexture() : null
  }
}
