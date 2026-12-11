/**
 * A depth image in metres, 0 where the sensor gave no reading. Sensors and
 * recordings hand out uint16 millimetres (or another integer scale); the core
 * works in float metres from the first step on.
 */
export interface DepthImage {
  width: number
  height: number
  /** Row-major metres, 0 = no reading. */
  data: Float32Array
}

export function createDepthImage(width: number, height: number): DepthImage {
  return { width, height, data: new Float32Array(width * height) }
}

/**
 * Metres from raw integer depth. `scale` is raw units per metre: 1000 for
 * millimetres (OpenNI2, the app's sessions), 5000 for TUM and ETH3D PNGs.
 * Readings outside `[minDepth, maxDepth]` become 0.
 */
export function fromRawDepth(
  raw: Uint16Array,
  width: number,
  height: number,
  scale = 1000,
  minDepth = 0,
  maxDepth = Infinity,
): DepthImage {
  if (raw.length !== width * height) {
    throw new Error(`depth has ${raw.length} values for ${width}x${height}`)
  }
  const out = createDepthImage(width, height)
  const inv = 1 / scale
  for (let i = 0; i < raw.length; i++) {
    const z = raw[i] * inv
    out.data[i] = z >= minDepth && z <= maxDepth && z > 0 ? z : 0
  }
  return out
}

/** The share of pixels holding a reading. */
export function validShare(depth: DepthImage): number {
  let n = 0
  for (let i = 0; i < depth.data.length; i++) if (depth.data[i] > 0) n++
  return n / Math.max(1, depth.data.length)
}
