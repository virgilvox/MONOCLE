/**
 * Reading and drawing the depth sensor's preview notes, and the advice shown
 * under them. Pure, so it is tested without a sensor or a canvas.
 */

import type { DepthPreviewFrame } from '@monoclejs/protocol'

/** The Astra family reads nothing nearer than this (millimetres). */
export const SENSOR_NEAR_MM = 600
/** Past this, readings are too noisy to scan with (millimetres). */
export const SENSOR_FAR_MM = 4000

/** The preview's millimetres, one per pixel, row by row (0 = no reading). */
export function decodeDepth(frame: DepthPreviewFrame): Uint16Array {
  const bytes = Uint8Array.from(atob(frame.depthMm), (char) => char.charCodeAt(0))
  if (bytes.length !== frame.width * frame.height * 2) {
    throw new Error('depth preview size does not match its width and height')
  }
  const view = new DataView(bytes.buffer)
  const depth = new Uint16Array(frame.width * frame.height)
  for (let i = 0; i < depth.length; i++) depth[i] = view.getUint16(i * 2, true)
  return depth
}

/**
 * Paint depth into RGBA pixels: near is bright and warm, far is dim and cool,
 * no reading is left dark. The scale runs from the sensor's near limit to the
 * far one, so the same distance keeps the same color between frames.
 */
export function paintDepth(depth: Uint16Array, pixels: Uint8ClampedArray): void {
  const span = SENSOR_FAR_MM - SENSOR_NEAR_MM
  for (let i = 0; i < depth.length; i++) {
    const mm = depth[i]!
    const o = i * 4
    if (mm === 0) {
      pixels[o] = 14
      pixels[o + 1] = 15
      pixels[o + 2] = 18
    } else {
      const t = 1 - Math.min(Math.max((mm - SENSOR_NEAR_MM) / span, 0), 1)
      pixels[o] = 40 + 215 * t
      pixels[o + 1] = 60 + 150 * t * t
      pixels[o + 2] = 120 - 70 * t
    }
    pixels[o + 3] = 255
  }
}

/** Metres to the centimetre, as a person would read a tape. */
export function metres(mm: number): string {
  return `${(mm / 1000).toFixed(2)} m`
}

/**
 * One sentence on framing, or null when the view looks scannable. The sensor
 * reads nothing nearer than about 0.6 m, so an object held too close shows as
 * a hole rather than as something near.
 */
export function rangeAdvice(frame: DepthPreviewFrame): string | null {
  if (frame.validShare < 0.05 || frame.nearMm === null) {
    return 'Nothing is in range. The sensor reads from about 0.6 m to 4 m: move it back from the object, or point it at something.'
  }
  if (frame.nearMm < SENSOR_NEAR_MM + 100) {
    return 'Something is at the near limit. Keep the object at least 0.6 m away, or parts of it will not read.'
  }
  if (frame.validShare < 0.4) {
    return 'Much of the view has no reading. Dark, shiny or very close surfaces do not read; the sensor needs 0.6 m or more.'
  }
  if (frame.medianMm !== null && frame.medianMm > SENSOR_FAR_MM) {
    return 'Most of the view is far away. Bring the sensor to within about 1.5 m of the object for detail.'
  }
  return null
}
