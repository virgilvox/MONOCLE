/**
 * Small depth images of input frames, for finding which keyframe a lost
 * camera is near. They come from the sensor's own frames, never from the
 * preview render.
 */

export interface DepthThumbnail {
  width: number
  height: number
  /** Metres, 0 where no reading. */
  data: Float32Array
}

/** Block-average a raw frame down to `width` x `height`, ignoring empty pixels. */
export function thumbnail(
  raw: Uint16Array,
  rawWidth: number,
  rawHeight: number,
  scale: number,
  width = 40,
  height = 30,
): DepthThumbnail {
  const sum = new Float64Array(width * height)
  const count = new Uint32Array(width * height)
  for (let y = 0; y < rawHeight; y++) {
    const ty = Math.min(height - 1, Math.floor((y * height) / rawHeight))
    for (let x = 0; x < rawWidth; x++) {
      const r = raw[y * rawWidth + x]
      if (r === 0) continue
      const t = ty * width + Math.min(width - 1, Math.floor((x * width) / rawWidth))
      sum[t] += r * scale
      count[t]++
    }
  }
  const data = new Float32Array(width * height)
  // A cell needs a quarter of its pixels to count, so a few stray readings
  // do not make a hole look solid.
  const cell = (rawWidth / width) * (rawHeight / height)
  for (let i = 0; i < data.length; i++) {
    if (count[i] >= cell / 4) data[i] = sum[i] / count[i]
  }
  return { width, height, data }
}

/**
 * How unlike two thumbnails are, in metres: the mean depth difference where
 * both have a reading, plus 0.25 m times the share of cells where only one
 * does. Infinity when they share under a fifth of their cells.
 */
export function thumbnailDistance(a: DepthThumbnail, b: DepthThumbnail): number {
  if (a.data.length !== b.data.length) throw new Error('thumbnails differ in size')
  let both = 0
  let one = 0
  let diff = 0
  for (let i = 0; i < a.data.length; i++) {
    const za = a.data[i]
    const zb = b.data[i]
    if (za > 0 && zb > 0) {
      both++
      diff += Math.abs(za - zb)
    } else if (za > 0 || zb > 0) {
      one++
    }
  }
  if (both < a.data.length / 5) return Infinity
  return diff / both + (0.25 * one) / (one + both)
}
