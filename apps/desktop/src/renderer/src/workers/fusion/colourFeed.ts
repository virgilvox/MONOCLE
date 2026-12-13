/**
 * Colour for a depth camera whose colour is a separate webcam (the Astra
 * Pro's "Astra Pro HD Camera"). The page hands this worker the camera's
 * frames as a stream; the last few are kept with the wall-clock time they
 * arrived, and a depth frame takes the one nearest its own read time
 * (`hostTime`, the same clock).
 *
 * Registration is nominal, as in sidecar/monocle_sidecar/sensors/registration.py:
 * both cameras are treated as sharing a centre (the few centimetres between
 * them are not measured), so a depth pixel's colour is where the colour
 * camera's pinhole sees the same ray. That is a centred crop and scale of
 * the colour image, the same for every depth, drawn in one call.
 */

import type { Intrinsics } from '@monoclejs/fusion'

/** The Astra Pro colour camera's field of view at 640x480 (Orbbec's figures). */
export const COLOUR_HFOV = (63.1 * Math.PI) / 180
export const COLOUR_VFOV = (49.4 * Math.PI) / 180
/** Frames kept: about 130 ms at 30 a second, past a tracking step's delay. */
const KEEP = 4
/** A colour frame further than this from the depth frame is not used. */
export const MAX_SKEW_MS = 120

/** What drawing a frame needs; a VideoFrame in the worker, a stand-in in tests. */
export interface ColourImage {
  readonly displayWidth: number
  readonly displayHeight: number
  close(): void
}

export interface Crop {
  sx: number
  sy: number
  sw: number
  sh: number
}

/** The part of a `width` x `height` colour image that the depth camera
 * `depth` sees, for colour and depth sharing a centre. */
export function colourCrop(depth: Intrinsics, width: number, height: number): Crop {
  const fx = width / 2 / Math.tan(COLOUR_HFOV / 2)
  const fy = height / 2 / Math.tan(COLOUR_VFOV / 2)
  const sx = width / 2 - (depth.cx * fx) / depth.fx
  const sy = height / 2 - (depth.cy * fy) / depth.fy
  return { sx, sy, sw: (depth.width * fx) / depth.fx, sh: (depth.height * fy) / depth.fy }
}

/** The kept frame nearest `at` (ms), within MAX_SKEW_MS. */
export function nearest<T>(frames: readonly { at: number; image: T }[], at: number): T | undefined {
  let best: { at: number; image: T } | undefined
  for (const frame of frames) {
    if (!best || Math.abs(frame.at - at) < Math.abs(best.at - at)) best = frame
  }
  return best && Math.abs(best.at - at) <= MAX_SKEW_MS ? best.image : undefined
}

type Draw = (
  image: ColourImage,
  crop: Crop,
  width: number,
  height: number,
) => Uint8ClampedArray | undefined

export class ColourFeed {
  private frames: { at: number; image: ColourImage }[] = []
  private reader: ReadableStreamDefaultReader<ColourImage> | null = null

  constructor(
    private readonly draw: Draw = canvasDraw(),
    private readonly now: () => number = () => performance.timeOrigin + performance.now(),
  ) {}

  /** Whether colour frames are arriving. */
  get live(): boolean {
    return this.frames.length > 0
  }

  /** Read frames from `readable` until it ends or another replaces it; null stops. */
  setSource(readable: ReadableStream<ColourImage> | null): void {
    void this.reader?.cancel().catch(() => undefined)
    this.reader = null
    this.clear()
    if (!readable) return
    const reader = readable.getReader()
    this.reader = reader
    void this.pump(reader)
  }

  /** Keep `image`, seen now. Exposed for tests. */
  push(image: ColourImage, at = this.now()): void {
    this.frames.push({ at, image })
    while (this.frames.length > KEEP) this.frames.shift()?.image.close()
  }

  /** RGBA at the depth's size for a depth frame read at `hostTime`
   * (seconds), or undefined when no colour frame is near it. */
  registered(hostTime: number, depth: Intrinsics): Uint8ClampedArray | undefined {
    const image = nearest(this.frames, hostTime * 1000)
    if (!image) return undefined
    const crop = colourCrop(depth, image.displayWidth, image.displayHeight)
    return this.draw(image, crop, depth.width, depth.height)
  }

  private async pump(reader: ReadableStreamDefaultReader<ColourImage>): Promise<void> {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done || this.reader !== reader) {
          value?.close()
          break
        }
        this.push(value)
      }
    } catch {
      // The camera stopped; depth goes on without colour.
    }
    if (this.reader === reader) {
      this.reader = null
      this.clear()
    }
  }

  private clear(): void {
    for (const frame of this.frames) frame.image.close()
    this.frames = []
  }
}

function canvasDraw(): Draw {
  let context: OffscreenCanvasRenderingContext2D | null = null
  return (image, crop, width, height) => {
    if (!context || context.canvas.width !== width || context.canvas.height !== height) {
      context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
      if (!context) return undefined
    }
    context.drawImage(
      image as unknown as CanvasImageSource,
      crop.sx,
      crop.sy,
      crop.sw,
      crop.sh,
      0,
      0,
      width,
      height,
    )
    return context.getImageData(0, 0, width, height).data
  }
}
