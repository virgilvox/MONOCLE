/**
 * What every scan in the fusion worker shares: the sensor's pinhole and the
 * most voxels a volume may hold.
 */

import type { Intrinsics } from '@monoclejs/fusion'
import type { SensorMeta } from '../../../../shared/sensorRelay'

/** The volume's size limit: 256^3 packed voxels is 64 MiB, and as much again to mesh. */
export const MAX_VOXELS = 256 ** 3

/** The sensor's pinhole from the relay's row-major 3x3. */
export function intrinsicsOf(meta: SensorMeta): Intrinsics {
  return {
    fx: meta.k[0]![0]!,
    fy: meta.k[1]![1]!,
    cx: meta.k[0]![2]!,
    cy: meta.k[1]![2]!,
    width: meta.width,
    height: meta.height,
  }
}

/** Whether a frame holds the pixels its size says. */
export function wholeFrame(frame: { width: number; height: number; depth: Uint16Array }): boolean {
  return frame.depth.length === frame.width * frame.height
}
