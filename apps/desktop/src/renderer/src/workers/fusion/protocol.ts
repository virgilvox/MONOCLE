/**
 * Messages between the page and the fusion worker.
 *
 * Page to worker: the relay's frames port, the preview canvas, and calls.
 * Each call names a method of `FusionMethods` and gets one `result` or
 * `failed` back with its id. Worker to page, unprompted: stream stats, and a
 * hand-held scan's tracking status.
 *
 * Two kinds of scan share the worker, one at a time: the depth camera on a
 * turntable (`TurntableMethods`) and the depth camera held in the hand
 * (`HandheldMethods`). A finished hand-held scan is fused again from its
 * recording in a finer volume (`RebuildMethods`).
 */

import type {
  CylinderCrop,
  DepthInput,
  FrameStatus,
  GridSpec,
  Intrinsics,
  MeshData,
  ScanPreset,
  TurntableAxis,
  Vec3,
} from '@monoclejs/fusion'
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

/** A turntable scan's methods: each one's parameters and result. */
export interface TurntableMethods {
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
}

export interface HandheldBeginResult {
  preset: ScanPreset
  /** The volume, placed along the first frame's view. */
  grid: GridSpec
  /** Truncation distance, metres. */
  truncation: number
  engine: 'gpu'
}

/** One frame a hand-held scan tracked, for the record kept with the mesh. */
export interface HandheldLogEntry {
  /** The sensor's frame number, as a recording's frames.jsonl numbers it. */
  frame: number
  /** Seconds since the epoch when the sensor helper read the frame. */
  hostTime: number
  status: FrameStatus
  fused: boolean
  relocalised: boolean
  /** Tracked with its colour image as well as its depth. */
  colour: boolean
  /** Camera to scan frame, column-major 4x4, metres; null where the frame was not placed. */
  pose: number[] | null
  /** Metres to where the middle of the view met the surface; null where it held no reading. */
  viewDepth: number | null
}

/** What a hand-held scan did, from its first frame to Stop. */
export interface HandheldScanResult {
  preset: ScanPreset
  grid: GridSpec
  truncation: number
  camera: Intrinsics
  depth: DepthInput
  engine: 'gpu'
  /** Every frame tracked, in order. */
  frames: HandheldLogEntry[]
  /** Frames the sensor sent while tracking was busy with an earlier one, not tracked. */
  skipped: number
}

/** A hand-held scan's methods. Markerless tracking: the page calls them only
 * when the user has turned it on (docs/FUSION-PLAN.md, section 2). */
export interface HandheldMethods {
  /**
   * Start a hand-held scan (and drop any earlier one) on the next frame: the
   * camera there is the scan's frame. Resolves once that frame is fused.
   */
  handheldBegin: { params: { preset: ScanPreset }; result: HandheldBeginResult }
  /** Stop tracking; the volume stays for `handheldMesh`. */
  handheldStop: { params: Record<string, never>; result: HandheldScanResult }
  /** The fused surface in the scan frame (the first frame's camera), metres. */
  handheldMesh: { params: { minWeight?: number }; result: MeshData }
  /** Free the volume, keeping its last preview on show until `release`. */
  handheldEnd: { params: Record<string, never>; result: null }
}

/** A rebuild's volume: fitted to the subject, finer than the live one. */
export interface RebuildSetup {
  grid: GridSpec
  /** The depth camera, at the size the frames were recorded. */
  camera: Intrinsics
  depth: DepthInput
  /** Truncation distance, metres. */
  truncation: number
  /** Keep a colour per voxel: the frames come with colour images. */
  colour: boolean
}

/** One recorded frame to fuse again, as its files hold it. */
export interface RebuildFrame {
  /** The frame's depth as the recorder wrote it: 16-bit PNG, raw sensor units. */
  depth: Uint8Array<ArrayBuffer>
  /** Its colour image, registered to the depth. */
  colour?: { type: 'image/jpeg' | 'image/png'; data: Uint8Array<ArrayBuffer> }
  /** Camera to scan frame, column-major 4x4, metres. */
  pose: number[]
}

/** Fusing a finished hand-held scan again from its recorded frames. */
export interface RebuildMethods {
  /** Open the rebuild's volume, dropping any earlier one. No scan may be open. */
  rebuildBegin: { params: RebuildSetup; result: null }
  /** Fuse frames at their poses. Resolves how many went in: one that does not decode is left out. */
  rebuildFrames: { params: { frames: RebuildFrame[] }; result: { fused: number } }
  /** The surface, in the scan frame, metres. */
  rebuildMesh: { params: { minWeight?: number }; result: MeshData }
  /** Free the volume. */
  rebuildEnd: { params: Record<string, never>; result: null }
}

/** Methods that are not one scan's. */
export interface SharedMethods {
  /** Go back to the live depth after a scan's preview was kept on show. */
  release: { params: Record<string, never>; result: null }
}

export type FusionMethods = TurntableMethods & HandheldMethods & RebuildMethods & SharedMethods
export type FusionMethod = keyof FusionMethods
export type TurntableMethod = keyof TurntableMethods
export type HandheldMethod = keyof HandheldMethods
export type RebuildMethod = keyof RebuildMethods

const HANDHELD_METHODS: Record<HandheldMethod, true> = {
  handheldBegin: true,
  handheldStop: true,
  handheldMesh: true,
  handheldEnd: true,
}

export function isHandheldMethod(method: string): method is HandheldMethod {
  return Object.hasOwn(HANDHELD_METHODS, method)
}

const REBUILD_METHODS: Record<RebuildMethod, true> = {
  rebuildBegin: true,
  rebuildFrames: true,
  rebuildMesh: true,
  rebuildEnd: true,
}

export function isRebuildMethod(method: string): method is RebuildMethod {
  return Object.hasOwn(REBUILD_METHODS, method)
}

/**
 * How a hand-held scan is going.
 *
 * - `starting`: waiting for the first frame.
 * - `tracking`: following the camera and fusing what tracks well.
 * - `settling`: found again after being lost; fusing resumes after a few
 *   frames that track well, so a wrong match cannot smear the model.
 * - `lost`: no pose; the scan waits for a view it recognises.
 * - `stopped`: Stop was pressed, or the stream ended.
 * - `failed`: tracking stopped on an error (`error` says which).
 */
export type HandheldState = 'starting' | 'tracking' | 'settling' | 'lost' | 'stopped' | 'failed'

/**
 * What would help, read from the last few frames.
 *
 * - `lost`: point the camera back at something already scanned.
 * - `fast`: frames jump further than tracking follows: move more slowly.
 * - `range`: little of the view lands in the volume: the subject is out of
 *   view, too near the sensor, or too far.
 * - `flat`: the view holds too little shape to fix the motion (a bare wall
 *   or floor): bring more of the subject into view.
 */
export type HandheldAdvice = 'none' | 'lost' | 'fast' | 'range' | 'flat'

export interface HandheldStatus {
  state: HandheldState
  advice: HandheldAdvice
  /** Frames tracked. */
  frames: number
  fused: number
  /** Frames that got no pose (failed, or while lost). */
  unplaced: number
  relocalised: number
  /** Frames the sensor sent while tracking was busy, not tracked. */
  skipped: number
  /** Frames tracked per second, over the last second. */
  fps: number
  /** Mean milliseconds to track and fuse a frame, over the last second. */
  trackMs: number
  /** Most frames over the last second were tracked with colour. */
  colour: boolean
  error: string | null
}

export type FusionRequest =
  | { type: 'port'; port: MessagePort }
  | { type: 'canvas'; canvas: OffscreenCanvas }
  /** The depth camera's colour webcam, as VideoFrames (null stops it). */
  | { type: 'colour'; readable: ReadableStream<VideoFrame> | null }
  | { type: 'call'; id: number; method: FusionMethod; params: unknown }

export type FusionReport =
  | { type: 'stats'; stats: FrameStreamStats }
  | { type: 'handheld'; status: HandheldStatus }
  | { type: 'result'; id: number; value: unknown }
  | { type: 'failed'; id: number; message: string }
