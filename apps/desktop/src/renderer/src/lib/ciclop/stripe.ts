/**
 * Finding a laser line in a camera frame. The line is red and runs roughly
 * up the (turned) image, so each row holds at most one crossing. Per row:
 * the red channel of the laser-on frame minus the laser-off frame, a light
 * blur, the strongest column, and the intensity-weighted center of a small
 * window around it, which places the line to a fraction of a pixel. This is
 * the method Horus uses (bq, GPL); the code is independent.
 */

export interface StripeOptions {
  /** Minimum red difference (0 to 255) a row's peak needs to count. */
  threshold: number
  /** Half-width of the box blur along the row; 0 turns it off. */
  blur: number
  /** Half-width of the window around the peak used for the center. */
  window: number
}

/** Horus's scanning defaults. Calibration on the pattern uses 30. */
export const SCAN_STRIPE: StripeOptions = { threshold: 50, blur: 2, window: 8 }
export const CALIBRATION_STRIPE: StripeOptions = { threshold: 30, blur: 2, window: 8 }

export interface Stripe {
  u: number[]
  v: number[]
  /** The laser-off color under each point, r g b repeated. */
  rgb: number[]
}

/**
 * The stripe in one frame pair. `on` and `off` are RGBA pixel arrays of the
 * same width x height frame.
 */
export function findStripe(
  on: Uint8ClampedArray,
  off: Uint8ClampedArray,
  width: number,
  height: number,
  options: StripeOptions = SCAN_STRIPE,
): Stripe {
  const stripe: Stripe = { u: [], v: [], rgb: [] }
  const row = new Float32Array(width)
  const blurred = new Float32Array(width)
  for (let y = 0; y < height; y += 1) {
    const base = y * width * 4
    for (let x = 0; x < width; x += 1) {
      const i = base + x * 4
      row[x] = Math.max(0, on[i]! - off[i]!)
    }
    const signal = options.blur > 0 ? boxBlur(row, blurred, options.blur) : row
    let peak = 0
    let peakAt = -1
    for (let x = 0; x < width; x += 1) {
      if (signal[x]! > peak) {
        peak = signal[x]!
        peakAt = x
      }
    }
    if (peakAt < 0 || peak < options.threshold) continue
    const from = Math.max(0, peakAt - options.window)
    const to = Math.min(width - 1, peakAt + options.window)
    let weight = 0
    let moment = 0
    for (let x = from; x <= to; x += 1) {
      // Only what stands above the threshold: the line, not its glow.
      const value = row[x]! - options.threshold
      if (value <= 0) continue
      weight += value
      moment += value * x
    }
    if (weight <= 0) continue
    const u = moment / weight
    stripe.u.push(u)
    stripe.v.push(y)
    const at = base + Math.round(u) * 4
    stripe.rgb.push(off[at]!, off[at + 1]!, off[at + 2]!)
  }
  return stripe
}

function boxBlur(source: Float32Array, target: Float32Array, radius: number): Float32Array {
  const n = source.length
  let sum = 0
  for (let x = -radius; x <= radius; x += 1) sum += source[Math.min(n - 1, Math.max(0, x))]!
  for (let x = 0; x < n; x += 1) {
    target[x] = sum / (2 * radius + 1)
    const leaving = source[Math.max(0, x - radius)]!
    const entering = source[Math.min(n - 1, x + radius + 1)]!
    sum += entering - leaving
  }
  return target
}
