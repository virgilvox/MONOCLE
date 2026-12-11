import type { CiclopCalibration } from '@monoclejs/protocol'

/** Matches TURNTABLE_VERSION in sidecar/monocle_sidecar/ciclop/turntable.py. */
export const TURNTABLE_RECORD_VERSION = 1

/**
 * What a turntable scan stages beside its frames as `turntable.json`: the
 * motor angle of each frame, in the order they were taken, and the scanner's
 * calibration when it has one. The sidecar places every view from these
 * angles instead of tracking the object between views.
 */
export interface TurntableRecord {
  version: typeof TURNTABLE_RECORD_VERSION
  angles: number[]
  calibration: CiclopCalibration | null
}

export function turntableRecord(
  angles: readonly number[],
  calibration: CiclopCalibration | null,
): TurntableRecord {
  return { version: TURNTABLE_RECORD_VERSION, angles: [...angles], calibration }
}
