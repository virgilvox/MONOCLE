/**
 * The camera intrinsics a Ciclop turntable scan hands the object engine
 * (staged as intrinsics.json). A webcam does not report its focal length, so
 * without this the engine guesses a 60 degree view, which for a Ciclop's
 * sideways C270 puts the focal length at 830 px instead of about 1430.
 *
 * Mirrors monocle_sidecar/ciclop/calibration.py: the nominal camera and
 * Camera.for_image's scaling.
 */

import type { CiclopCalibration } from '@monoclejs/protocol'

export interface Intrinsics {
  fx: number
  fy: number
  cx: number
  cy: number
  width: number
  height: number
}

const NOMINAL_LONG_SIDE = 1280
const NOMINAL_FOCAL = 1430
const NOMINAL_CY_OFFSET = -20

export function ciclopIntrinsics(
  width: number,
  height: number,
  calibration: CiclopCalibration | null,
): Intrinsics {
  if (!calibration) {
    const scale = Math.max(width, height) / NOMINAL_LONG_SIDE
    return {
      fx: NOMINAL_FOCAL * scale,
      fy: NOMINAL_FOCAL * scale,
      cx: width / 2,
      cy: height / 2 + NOMINAL_CY_OFFSET * scale,
      width,
      height,
    }
  }
  const cam = calibration.camera
  if (cam.width === width && cam.height === height) {
    return { fx: cam.fx, fy: cam.fy, cx: cam.cx, cy: cam.cy, width, height }
  }
  const scale = Math.max(width, height) / Math.max(cam.width, cam.height)
  return {
    fx: cam.fx * scale,
    fy: cam.fy * scale,
    cx: (cam.cx * width) / cam.width,
    cy: (cam.cy * height) / cam.height,
    width,
    height,
  }
}
