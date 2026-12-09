/**
 * How much a frame changed since the last kept one, measured on small grayscale
 * samples. Pure math with no canvas, so the keyframe gate's decisions can be
 * tested directly.
 *
 * Two measures, one per capture motion:
 *
 * - Moving camera: the mean absolute change over the whole frame. Everything
 *   shifts as the camera moves.
 * - Turning object, still camera: the share of the object's region that
 *   changed, where the object's region is whatever differs from the empty
 *   scene. The rest of the frame holds still, so a whole-frame mean stays low:
 *   a 10 degree turn of a mug filling 6% of the frame averages 2.2 to 2.7, under
 *   the moving-camera threshold, and frames would be kept only every 25 to 30
 *   degrees. Measured on the turntable fixtures (sidecar/monocle_eval), a turn
 *   changes 14 to 22% of the region at 2.5 degrees, 34 to 48% at 5, 46 to 60%
 *   at 7.5, and 53 to 67% at 10.
 */

/** A per-pixel gray change above this (0..255) counts as changed; sensor noise
 * on a 160 px sample stays well under it. */
export const CHANGE_LEVEL = 12
/** Keep a turned-object frame once this share of the object's region changed:
 * about every 6 to 8 degrees of turn. */
export const MIN_TURN_CHANGE = 0.45
/** Below this share of the frame differing from the empty scene, nothing is in
 * view. Matches the sidecar's MIN_AREA_FRACTION (models/mask/background_diff.py). */
export const MIN_OBJECT_FRACTION = 0.002

/** Rec. 601 luma of RGBA pixel data into `out` (one value per pixel). */
export function toGray(rgba: ArrayLike<number>, out: Float32Array): Float32Array {
  for (let i = 0; i < out.length; i += 1) {
    const p = i * 4
    out[i] = 0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!
  }
  return out
}

/** Mean absolute difference of two equal-length samples. */
export function meanAbsDiff(a: Float32Array, b: Float32Array): number {
  let sum = 0
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i]! - b[i]!)
  return sum / a.length
}

/** Share of the frame that differs from the empty scene: the object in view. */
export function objectFraction(gray: Float32Array, reference: Float32Array): number {
  let count = 0
  for (let i = 0; i < gray.length; i += 1) {
    if (Math.abs(gray[i]! - reference[i]!) > CHANGE_LEVEL) count += 1
  }
  return count / gray.length
}

/**
 * Share of the object's region that changed between the last kept frame and
 * this one. The region is the union of where either frame differs from the
 * empty scene, so an object turning out of a spot still counts. 0 when neither
 * frame shows anything.
 */
export function turnChange(
  gray: Float32Array,
  kept: Float32Array,
  reference: Float32Array,
): number {
  let region = 0
  let changed = 0
  for (let i = 0; i < gray.length; i += 1) {
    const now = gray[i]!
    const before = kept[i]!
    const empty = reference[i]!
    if (Math.abs(now - empty) <= CHANGE_LEVEL && Math.abs(before - empty) <= CHANGE_LEVEL) continue
    region += 1
    if (Math.abs(now - before) > CHANGE_LEVEL) changed += 1
  }
  return region === 0 ? 0 : changed / region
}

/** Per-pixel median of several equal-length samples, so a hand passing through
 * one empty-scene frame does not become part of the reference. */
export function medianSample(samples: Float32Array[]): Float32Array {
  if (samples.length === 0) throw new Error('medianSample needs at least one sample')
  const out = new Float32Array(samples[0]!.length)
  const column = new Array<number>(samples.length)
  for (let i = 0; i < out.length; i += 1) {
    for (let s = 0; s < samples.length; s += 1) column[s] = samples[s]![i]!
    column.sort((x, y) => x - y)
    const mid = column.length >> 1
    out[i] = column.length % 2 ? column[mid]! : (column[mid - 1]! + column[mid]!) / 2
  }
  return out
}
