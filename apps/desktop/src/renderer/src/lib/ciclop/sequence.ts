/**
 * Where the turntable goes during each Ciclop run, and when the lasers fire.
 * Angles are the board's absolute positions in degrees from where the run
 * started (the board's origin is reset first).
 */

/** Views for a turntable (AI) scan: one frame per stop, evenly around. */
export const VIEW_CHOICES = [24, 36, 48] as const
export type ViewCount = (typeof VIEW_CHOICES)[number]
export const DEFAULT_VIEWS: ViewCount = 36

/** Laser scan steps: Horus scans at 0.45 degrees; coarser is faster. */
export const LASER_STEPS = [
  { degrees: 1.8, label: 'Fast' },
  { degrees: 0.9, label: 'Standard' },
  { degrees: 0.45, label: 'Fine' },
] as const
export type LaserStepDegrees = (typeof LASER_STEPS)[number]['degrees']
export const DEFAULT_LASER_STEP: LaserStepDegrees = 0.9

export interface Stop {
  angle: number
  /** Fire the lasers here (a laser scan, or the middle of a calibration). */
  lasers: boolean
}

export function turntableStops(views: number): Stop[] {
  return evenly(360 / views, views).map((angle) => ({ angle, lasers: false }))
}

export function laserStops(stepDegrees: number): Stop[] {
  return evenly(stepDegrees, Math.round(360 / stepDegrees)).map((angle) => ({
    angle,
    lasers: true,
  }))
}

/**
 * The Horus calibration sweep: the pattern turns from -90 to +90 degrees in
 * 3 degree steps; the lasers fire only within 25 degrees of facing the
 * camera, where their line crosses the pattern.
 */
export const CALIBRATION_STEP = 3
export const CALIBRATION_HALF_RANGE = 90
export const CALIBRATION_LASER_WINDOW = 25

export function calibrationStops(
  step = CALIBRATION_STEP,
  halfRange = CALIBRATION_HALF_RANGE,
  window = CALIBRATION_LASER_WINDOW,
): Stop[] {
  const stops: Stop[] = []
  const count = Math.round((2 * halfRange) / step)
  for (let i = 0; i <= count; i += 1) {
    const angle = round(-halfRange + i * step)
    stops.push({ angle, lasers: Math.abs(angle) <= window })
  }
  return stops
}

/** Empty-platform laser lines: a few stops, so a scratch on the platform at
 * one angle does not decide the plane. */
export function emptyPlatformStops(): Stop[] {
  return [0, 90, 180, 270].map((angle) => ({ angle, lasers: true }))
}

function evenly(step: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => round(i * step))
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}
