/**
 * Depth clean-up before tracking and fusion: an edge-preserving bilateral
 * filter, removal of the "flying" pixels a structured-light sensor leaves
 * along depth edges, and a pyramid of halved images for coarse-to-fine
 * tracking. Invalid pixels (0) are never averaged in, and averaging never
 * crosses a depth step, so the filters cannot invent surfaces between a near
 * object and the wall behind it.
 */

import { createDepthImage, type DepthImage } from './depthImage'

export interface BilateralOptions {
  /** Kernel radius in pixels. */
  radius: number
  /** Spatial sigma in pixels. */
  sigmaSpace: number
  /** Range sigma in metres. */
  sigmaDepth: number
}

// PCL KinFu's values: 4.5 px spatial, 30 mm range, over a 13x13 window.
export const DEFAULT_BILATERAL: BilateralOptions = { radius: 6, sigmaSpace: 4.5, sigmaDepth: 0.03 }

export function bilateralFilter(
  depth: DepthImage,
  options: BilateralOptions = DEFAULT_BILATERAL,
): DepthImage {
  const { width, height, data } = depth
  const out = createDepthImage(width, height)
  const r = options.radius
  const spatial = new Float32Array((2 * r + 1) * (2 * r + 1))
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      spatial[(dy + r) * (2 * r + 1) + dx + r] = Math.exp(
        -(dx * dx + dy * dy) / (2 * options.sigmaSpace * options.sigmaSpace),
      )
    }
  }
  const rangeScale = -1 / (2 * options.sigmaDepth * options.sigmaDepth)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const z = data[y * width + x]
      if (z <= 0) continue
      let sum = 0
      let weightSum = 0
      const y0 = Math.max(0, y - r)
      const y1 = Math.min(height - 1, y + r)
      const x0 = Math.max(0, x - r)
      const x1 = Math.min(width - 1, x + r)
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          const zn = data[yy * width + xx]
          if (zn <= 0) continue
          const dz = zn - z
          const w =
            spatial[(yy - y + r) * (2 * r + 1) + xx - x + r] * Math.exp(dz * dz * rangeScale)
          sum += w * zn
          weightSum += w
        }
      }
      out.data[y * width + x] = sum / weightSum
    }
  }
  return out
}

/**
 * Zero pixels on a depth step: those with a 4-neighbour more than
 * `jump + slope * z^2` metres nearer or farther. Such pixels mix foreground and
 * background and land in empty space.
 */
export function removeDepthEdges(depth: DepthImage, jump = 0.01, slope = 0.02): DepthImage {
  const { width, height, data } = depth
  const out = createDepthImage(width, height)
  out.data.set(data)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const z = data[i]
      if (z <= 0) continue
      const limit = jump + slope * z * z
      const neighbours = [
        x > 0 ? data[i - 1] : 0,
        x < width - 1 ? data[i + 1] : 0,
        y > 0 ? data[i - width] : 0,
        y < height - 1 ? data[i + width] : 0,
      ]
      for (const zn of neighbours) {
        if (zn > 0 && Math.abs(zn - z) > limit) {
          out.data[i] = 0
          break
        }
      }
    }
  }
  return out
}

/**
 * Halve a depth image: each output pixel averages the valid pixels of its
 * 2x2 block that lie within `maxStep` metres of the block's first valid
 * pixel, so a block straddling an edge keeps one side, not the mean of both.
 */
export function halve(depth: DepthImage, maxStep = 0.03): DepthImage {
  const width = depth.width >> 1
  const height = depth.height >> 1
  const out = createDepthImage(width, height)
  const src = depth.data
  const sw = depth.width
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = 2 * y * sw + 2 * x
      const block = [src[i], src[i + 1], src[i + sw], src[i + sw + 1]]
      let ref = 0
      for (const z of block) {
        if (z > 0) {
          ref = z
          break
        }
      }
      if (ref === 0) continue
      let sum = 0
      let n = 0
      for (const z of block) {
        if (z > 0 && Math.abs(z - ref) <= maxStep) {
          sum += z
          n++
        }
      }
      out.data[y * width + x] = sum / n
    }
  }
  return out
}

/** Level 0 is `depth` itself; each further level is the previous halved. */
export function buildPyramid(depth: DepthImage, levels: number, maxStep = 0.03): DepthImage[] {
  const pyramid = [depth]
  for (let i = 1; i < levels; i++) pyramid.push(halve(pyramid[i - 1], maxStep))
  return pyramid
}
