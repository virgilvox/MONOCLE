/**
 * Turning camera frames a quarter turn at a time. The Ciclop's webcam is
 * mounted on its side, so its frames are turned upright before they are
 * shown, kept, or measured; everything downstream (stripe rows, the
 * calibration's intrinsics) works in the turned image.
 */

export type Rotation = 0 | 90 | 180 | 270

export const ROTATIONS: readonly Rotation[] = [0, 90, 180, 270]

export function isRotation(value: unknown): value is Rotation {
  return value === 0 || value === 90 || value === 180 || value === 270
}

/** The size of a frame after turning it clockwise. */
export function rotatedSize(
  width: number,
  height: number,
  rotation: Rotation,
): { width: number; height: number } {
  return rotation === 90 || rotation === 270 ? { width: height, height: width } : { width, height }
}

/**
 * The canvas transform (a, b, c, d, e, f) that draws a width x height source
 * turned clockwise by the rotation into a canvas of the rotated size.
 */
export function rotationTransform(
  width: number,
  height: number,
  rotation: Rotation,
): [number, number, number, number, number, number] {
  switch (rotation) {
    case 90:
      return [0, 1, -1, 0, height, 0]
    case 180:
      return [-1, 0, 0, -1, width, height]
    case 270:
      return [0, -1, 1, 0, 0, width]
    default:
      return [1, 0, 0, 1, 0, 0]
  }
}

/** Where a source pixel lands after the transform. */
export function applyTransform(
  transform: [number, number, number, number, number, number],
  x: number,
  y: number,
): [number, number] {
  const [a, b, c, d, e, f] = transform
  return [a * x + c * y + e, b * x + d * y + f]
}

/** Draw a frame turned clockwise into a new bitmap. */
export async function rotateFrame(
  source: CanvasImageSource,
  width: number,
  height: number,
  rotation: Rotation,
): Promise<ImageBitmap> {
  if (rotation === 0) return createImageBitmap(source)
  const size = rotatedSize(width, height, rotation)
  const canvas = new OffscreenCanvas(size.width, size.height)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('No 2D canvas to turn the frame.')
  context.setTransform(...rotationTransform(width, height, rotation))
  context.drawImage(source, 0, 0)
  return canvas.transferToImageBitmap()
}
