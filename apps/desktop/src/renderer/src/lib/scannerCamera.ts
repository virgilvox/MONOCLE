/**
 * Which camera, and at what size, each scanner wants. A Ciclop's C270 is
 * calibrated at its full 1280 x 960. A depth camera's color is registered to
 * its depth at 640 x 480 (sidecar/monocle_sidecar/sensors/registration.py),
 * and comes from its own UVC camera, which the system lists by name.
 */

import type { ScannerKind } from './methods'

export interface CameraSize {
  width: number
  height: number
}

export function scannerCameraSize(
  scanner: ScannerKind,
  liveDepth: boolean,
): CameraSize | undefined {
  if (scanner === 'ciclop') return { width: 1280, height: 960 }
  if (scanner === 'depth-camera' && liveDepth) return { width: 640, height: 480 }
  return undefined
}

// "Astra Pro HD Camera" on macOS; Orbbec's other models name theirs the same way.
const DEPTH_COLOR_CAMERA = /astra|orbbec/i

/** The depth sensor's own color camera among the devices, if it is listed. */
export function depthColorCamera(
  devices: readonly { deviceId: string; label: string }[],
): string | undefined {
  return devices.find((device) => DEPTH_COLOR_CAMERA.test(device.label))?.deviceId
}
