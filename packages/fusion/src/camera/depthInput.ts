/**
 * How a sensor's raw 16-bit depth becomes the metres the volume fuses: the
 * unit, the usable range, and whether pixels on depth steps are dropped.
 * Both engines read frames through this, so a session fuses the same pixels
 * on the CPU and the GPU.
 */

export interface DepthInput {
  /** Metres per raw unit: 0.001 for millimetres, 0.0002 for TUM's 5000 per metre. */
  scale: number
  minDepth: number
  maxDepth: number
  /** Remove pixels on depth steps (see `removeDepthEdges`), or null to keep them. */
  edges: { jump: number; slope: number } | null
}

export const DEFAULT_DEPTH_INPUT: DepthInput = {
  scale: 0.001,
  minDepth: 0.3,
  maxDepth: 3,
  edges: { jump: 0.01, slope: 0.02 },
}
