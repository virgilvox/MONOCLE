/**
 * Messages between the page and the fusion worker.
 *
 * Page to worker: the relay's frames port, the preview canvas, and calls.
 * Each call names a method of `FusionMethods` and gets one `result` or
 * `failed` back with its id. Worker to page, unprompted: stream stats.
 */

import type { CylinderCrop, GridSpec, MeshData, TurntableAxis, Vec3 } from '@monoclejs/fusion'
import type { FrameStreamStats } from '../../lib/frameStream'

/** A turntable scan: each stop is placed by the motor angle about the axis. */
export interface TurntableSetup {
  axis: TurntableAxis
  /** Only points in this cylinder above the platter are fused. */
  crop: CylinderCrop
  /** Voxel edge, metres. Coarsened if the cylinder would need too many. */
  voxel: number
}

/** What one stop of the platter gave. */
export interface StopResult {
  degrees: number
  /** The sensor's numbers for the frames whose median was taken. */
  frames: number[]
  /** Share of the median frame's pixels holding a reading. */
  valid: number
  /** Whether the stop was fused (false for calibration stops). */
  fused: boolean
}

export interface CalibrationResult {
  axis: TurntableAxis
  /** RMS of the board planes against the solved axis, metres. */
  rms: number
  /** The board's measured turn per degree the motor was told: 1 when the motor settings are right. */
  angleScale: number
  /** Stops whose board was found. */
  used: number
  /** Angles of stops where no board was found. */
  skipped: number[]
}

export interface BeginResult {
  grid: GridSpec
  /** Which engine fuses: the GPU, or the CPU reference where there is no WebGPU. */
  engine: 'gpu' | 'cpu'
}

/** Each method's parameters and result. */
export interface FusionMethods {
  /** Start a turntable scan (and drop any earlier one). */
  begin: { params: TurntableSetup; result: BeginResult }
  /**
   * The median of the next `frames` frames from the sensor, taken at the
   * platter angle `degrees`. With `fuse`, it is fused at that angle; without,
   * it is kept for `calibrate`.
   */
  capture: { params: { degrees: number; frames: number; fuse: boolean }; result: StopResult }
  /** Forget any stops kept for a calibration, before a new sweep. */
  startSweep: { params: Record<string, never>; result: null }
  /** Solve the turntable axis from the stops kept without fusing, then forget them. */
  calibrate: { params: { up?: Vec3 }; result: CalibrationResult }
  /** The fused surface, in the object frame (the camera frame at angle 0), metres. */
  mesh: { params: { minWeight?: number }; result: MeshData }
  /** Free the volume. A scan that fused anything keeps its last preview on
   * show until `release`, so the user sees what was scanned. */
  end: { params: Record<string, never>; result: null }
  /** Go back to the live depth after a scan's preview was kept on show. */
  release: { params: Record<string, never>; result: null }
}

export type FusionMethod = keyof FusionMethods

export type FusionRequest =
  | { type: 'port'; port: MessagePort }
  | { type: 'canvas'; canvas: OffscreenCanvas }
  | { type: 'call'; id: number; method: FusionMethod; params: unknown }

export type FusionReport =
  | { type: 'stats'; stats: FrameStreamStats }
  | { type: 'result'; id: number; value: unknown }
  | { type: 'failed'; id: number; message: string }
