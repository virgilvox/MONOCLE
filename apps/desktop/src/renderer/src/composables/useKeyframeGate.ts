/**
 * Gates keyframes so only useful ones reach disk. A frame is accepted when it
 * is sharp enough (variance of the Laplacian, the classic focus measure) and
 * the view has changed enough since the last accepted frame to add coverage,
 * without being so blurred by motion that geometry would smear.
 *
 * With an empty-scene reference (a turn-the-object scan, see setReference) the
 * change is measured on the object alone and nothing is kept while no object
 * is in view; lib/frameChange explains why and holds the thresholds.
 *
 * Everything runs on a small grayscale downscale of the frame, so the cost is a
 * few milliseconds regardless of camera resolution.
 */

import {
  meanAbsDiff,
  medianSample,
  MIN_OBJECT_FRACTION,
  MIN_TURN_CHANGE,
  objectFraction,
  toGray,
  turnChange,
} from '../lib/frameChange'

const SAMPLE_WIDTH = 160

/** Why a frame was or was not accepted, surfaced to the capture HUD. */
export type GateReason =
  'searching' | 'accepted' | 'too-blurry' | 'hold-steady' | 'move-more' | 'first' | 'no-object'

export interface GateResult {
  accept: boolean
  reason: GateReason
  /** Variance-of-Laplacian focus score. Higher is sharper. */
  sharpness: number
  /** Mean absolute pixel change since the last evaluated frame, 0..255. */
  motion: number
}

export interface GateThresholds {
  /** Absolute focus floor; frames below this are always rejected as blurry. */
  minSharpness: number
  /** Accept only frames at least this fraction of the sharpest seen so far, so a
   * soft or low-light camera is judged against itself, not a fixed number. */
  sharpnessFraction: number
  /** A new viewpoint needs at least this much change from the last kept frame. */
  minMotion: number
  /** Above this, the camera is moving too fast and the frame is likely smeared. */
  maxMotion: number
}

const DEFAULT_THRESHOLDS: GateThresholds = {
  minSharpness: 8,
  sharpnessFraction: 0.5,
  minMotion: 3.5,
  maxMotion: 42,
}

/** What the accept rule needs to know about one frame. */
export interface FrameReading {
  sharp: boolean
  /** Whole-frame change since the previous evaluated frame; Infinity for the first. */
  motion: number
  /** Whether a frame has been kept yet. */
  hasKept: boolean
  /** Change since the last kept frame, in the active measure's units. */
  change: number
  /** False when an empty-scene reference shows nothing in view. */
  objectInView: boolean
}

/**
 * The accept rule. `minChange` is the moving-camera mean-change floor, or the
 * turned-object share when the gate has an empty-scene reference.
 */
export function judgeFrame(
  reading: FrameReading,
  minChange: number,
  maxMotion: number,
): { accept: boolean; reason: GateReason } {
  if (!reading.sharp) return { accept: false, reason: 'too-blurry' }
  if (reading.motion > maxMotion && Number.isFinite(reading.motion)) {
    return { accept: false, reason: 'hold-steady' }
  }
  if (!reading.objectInView) return { accept: false, reason: 'no-object' }
  if (!reading.hasKept) return { accept: true, reason: 'first' }
  if (reading.change < minChange) return { accept: false, reason: 'move-more' }
  return { accept: true, reason: 'accepted' }
}

export function useKeyframeGate(thresholds: Partial<GateThresholds> = {}) {
  const limits = { ...DEFAULT_THRESHOLDS, ...thresholds }

  let canvas: OffscreenCanvas | null = null
  let ctx: OffscreenCanvasRenderingContext2D | null = null
  let sampleHeight = 0
  // Grayscale buffers for the current frame, the previous frame (motion), and
  // the last frame we actually kept (coverage progress).
  let gray: Float32Array | null = null
  let previous: Float32Array | null = null
  let lastKept: Float32Array | null = null
  // The empty scene of a turn-the-object scan; null for a moving camera.
  let reference: Float32Array | null = null
  // Sharpest focus score seen recently; decays slowly so the accept floor tracks
  // the current scene and lighting instead of a fixed threshold.
  let peakSharpness = 0

  function ensureCanvas(width: number, height: number): boolean {
    sampleHeight = Math.max(1, Math.round((SAMPLE_WIDTH * height) / width))
    if (!canvas || canvas.width !== SAMPLE_WIDTH || canvas.height !== sampleHeight) {
      canvas = new OffscreenCanvas(SAMPLE_WIDTH, sampleHeight)
      ctx = canvas.getContext('2d', { willReadFrequently: true })
      gray = new Float32Array(SAMPLE_WIDTH * sampleHeight)
      previous = null
      lastKept = null
      reference = null
      peakSharpness = 0
    }
    return ctx !== null && gray !== null
  }

  /** Draw a bitmap into the sample canvas and return its grayscale. */
  function sample(bitmap: ImageBitmap): Float32Array | null {
    if (!ensureCanvas(bitmap.width, bitmap.height) || !ctx || !gray) return null
    ctx.drawImage(bitmap, 0, 0, SAMPLE_WIDTH, sampleHeight)
    return toGray(ctx.getImageData(0, 0, SAMPLE_WIDTH, sampleHeight).data, gray)
  }

  /** Variance of the 4-neighbor Laplacian across the interior of the sample. */
  function varianceOfLaplacian(buffer: Float32Array, width: number, height: number): number {
    const values: number[] = []
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const i = y * width + x
        const lap =
          buffer[i - 1]! + buffer[i + 1]! + buffer[i - width]! + buffer[i + width]! - 4 * buffer[i]!
        values.push(lap)
      }
    }
    if (values.length === 0) return 0
    let mean = 0
    for (const v of values) mean += v
    mean /= values.length
    let variance = 0
    for (const v of values) variance += (v - mean) * (v - mean)
    return variance / values.length
  }

  /**
   * Evaluate one frame. Does not consume the bitmap; the caller keeps ownership
   * and may still encode it if the frame is accepted.
   */
  function evaluate(bitmap: ImageBitmap): GateResult {
    const current = sample(bitmap)
    if (!current) return { accept: false, reason: 'too-blurry', sharpness: 0, motion: 0 }

    const sharpness = varianceOfLaplacian(current, SAMPLE_WIDTH, sampleHeight)
    peakSharpness = Math.max(sharpness, peakSharpness * 0.99)
    const sharpFloor = Math.max(limits.minSharpness, peakSharpness * limits.sharpnessFraction)
    const motion = previous ? meanAbsDiff(current, previous) : Number.POSITIVE_INFINITY
    previous = current.slice()

    let change = 0
    if (lastKept) {
      change = reference ? turnChange(current, lastKept, reference) : meanAbsDiff(current, lastKept)
    }
    const { accept, reason } = judgeFrame(
      {
        sharp: sharpness >= sharpFloor,
        motion,
        hasKept: lastKept !== null,
        change,
        objectInView: !reference || objectFraction(current, reference) >= MIN_OBJECT_FRACTION,
      },
      reference ? MIN_TURN_CHANGE : limits.minMotion,
      limits.maxMotion,
    )

    if (accept) lastKept = current.slice()
    return { accept, reason, sharpness, motion: Number.isFinite(motion) ? motion : 0 }
  }

  /**
   * Measure change against the empty scene from now on: the per-pixel median of
   * these frames of it, taken from the same still camera. Pass an empty list to
   * go back to the moving-camera measure. Clears the kept frame.
   */
  function setReference(bitmaps: ImageBitmap[]): void {
    const samples: Float32Array[] = []
    for (const bitmap of bitmaps) {
      const gray = sample(bitmap)
      if (gray) samples.push(gray.slice())
    }
    reference = samples.length > 0 ? medianSample(samples) : null
    previous = null
    lastKept = null
  }

  function reset(): void {
    previous = null
    lastKept = null
    reference = null
    peakSharpness = 0
  }

  return { evaluate, setReference, reset }
}
