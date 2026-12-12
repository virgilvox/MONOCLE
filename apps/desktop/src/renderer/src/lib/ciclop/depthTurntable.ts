/**
 * A depth camera on the Ciclop's turntable (docs/FUSION-PLAN.md, phase 3):
 * the numbers a scan uses, the checks on a calibration, and the record kept
 * with the fused mesh. Pure, so it is tested without a sensor or a board.
 *
 * Each stop's pose is the motor angle about the calibrated axis; nothing is
 * estimated from the depth.
 */

import {
  type CylinderCrop,
  type GridSpec,
  type Mat4,
  type TurntableAxis,
  turntablePose,
} from '@monoclejs/fusion'
import type { SensorMeta } from '../../../../shared/sensorRelay'
import type { CalibrationResult, StopResult } from '../../workers/fusion/protocol'

/** Frames per stop. Their median halves the sensor's noise or better. */
export const FRAMES_PER_STOP = 5

/**
 * What is fused: a cylinder over the platform, 20 cm across like the Ciclop's
 * platform and 20 cm tall, starting 4 mm above the platform top so the
 * platform itself stays out.
 */
export const DEPTH_CROP: CylinderCrop = { radius: 0.1, minHeight: 0.004, maxHeight: 0.2 }

/**
 * Voxel edge, metres. An Astra at 0.7 m sees about 1.2 mm per pixel and reads
 * depth to 1.5 to 2 mm, so finer voxels would only hold noise.
 */
export const DEPTH_VOXEL = 0.0015

/** A calibration this good or better is kept (see `calibrationProblem`). */
export const MIN_BOARD_VIEWS = 5
export const MAX_ANGLE_SCALE_ERROR = 0.05
export const MAX_CALIBRATION_RMS_M = 0.003

/** The depth camera's turntable axis, as saved with the scanner's settings. */
export interface DepthAxisCalibration extends TurntableAxis {
  /** RMS of the board planes against the axis, metres. */
  rms: number
  /** The board's turn per degree the motor was told. */
  angleScale: number
  /** The sensor it was made with: another sensor or image size needs its own. */
  sensor: { name: string; width: number; height: number }
  /** ISO 8601. */
  calibratedAt: string
}

/** Why a calibration should not be kept, or null when it is good. */
export function calibrationProblem(result: CalibrationResult, views: number): string | null {
  if (result.used < Math.min(MIN_BOARD_VIEWS, views)) {
    return (
      `The board was found in only ${result.used} of ${views} views. Stand a flat board, such ` +
      'as a hardback book, upright near the middle of the platform facing the depth camera, ' +
      'and calibrate again.'
    )
  }
  if (Math.abs(result.angleScale - 1) > MAX_ANGLE_SCALE_ERROR) {
    const turned = (result.angleScale * 15).toFixed(1)
    return (
      `The board turned ${turned} degrees for every 15 the platform was told to. Check that ` +
      'the board did not slip, and that the scanner is a Ciclop with its usual motor settings.'
    )
  }
  if (result.rms > MAX_CALIBRATION_RMS_M) {
    const mm = (result.rms * 1000).toFixed(1)
    return (
      `The board's sides fit one axis only to ${mm} mm. Use a flatter, stiffer board and keep ` +
      'it from rocking as the platform turns.'
    )
  }
  return null
}

export function depthAxisFrom(
  result: CalibrationResult,
  sensor: SensorMeta,
  now: Date,
): DepthAxisCalibration {
  return {
    axis: result.axis.axis,
    point: result.axis.point,
    direction: result.axis.direction,
    rms: result.rms,
    angleScale: result.angleScale,
    sensor: { name: sensor.name, width: sensor.width, height: sensor.height },
    calibratedAt: now.toISOString(),
  }
}

/** Whether a saved calibration was made with this sensor at this image size. */
export function calibrationFits(saved: DepthAxisCalibration, sensor: SensorMeta | null): boolean {
  return (
    sensor !== null && saved.sensor.width === sensor.width && saved.sensor.height === sensor.height
  )
}

/** The pose source of a scan: the axis alone, without the calibration's report. */
export function axisOf(saved: DepthAxisCalibration): TurntableAxis {
  return { axis: [...saved.axis], point: [...saved.point], direction: saved.direction }
}

/**
 * What the sidecar keeps beside the fused mesh: where each stop was, the
 * camera's pose there (camera to object frame, row-major 4x4, metres), and
 * the volume. The mesh is in the object frame, the camera frame at angle 0.
 */
export interface DepthTurntableRecord {
  version: 1
  axis: TurntableAxis
  crop: CylinderCrop
  grid: GridSpec
  engine: 'gpu' | 'cpu'
  framesPerStop: number
  stops: (StopResult & { pose: number[][] })[]
}

export function depthTurntableRecord(
  axis: TurntableAxis,
  crop: CylinderCrop,
  grid: GridSpec,
  engine: 'gpu' | 'cpu',
  stops: StopResult[],
): DepthTurntableRecord {
  return {
    version: 1,
    axis,
    crop,
    grid,
    engine,
    framesPerStop: FRAMES_PER_STOP,
    stops: stops.map((stop) => ({ ...stop, pose: rowMajor(turntablePose(axis, stop.degrees)) })),
  }
}

function rowMajor(m: Mat4): number[][] {
  return [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => m[c * 4 + r]!))
}
