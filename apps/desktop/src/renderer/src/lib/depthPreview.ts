/**
 * Painting a depth frame for the live view the fusion worker draws. Pure, so
 * it is tested without a sensor or a canvas.
 */

/** The Astra family reads nothing nearer than this (millimetres). */
export const SENSOR_NEAR_MM = 600
/** Past this, readings are too noisy to scan with (millimetres). */
export const SENSOR_FAR_MM = 4000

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
