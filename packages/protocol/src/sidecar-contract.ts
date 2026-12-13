/**
 * The typed contract between the MONOCLE app and the Python inference sidecar.
 * The sidecar's registry mirrors these shapes. Keep both sides in step and bump
 * PROTOCOL_VERSION on any breaking change so the app can refuse a mismatch.
 */

export const PROTOCOL_VERSION = 2

/** Request methods the app sends to the sidecar. */
export const SidecarMethod = {
  Health: 'health',
  ListBackends: 'listBackends',
  Reconstruct: 'reconstruct',
  /** Ingest a dropped-in video or image folder into a frames directory, choosing
   * a bounded set of sharp, well-spread keyframes, so the same reconstruct path
   * runs over imported media. */
  PrepareMedia: 'prepareMedia',
  /** Start an experimental incremental reconstruction that streams mesh updates
   * as frames are staged; ends when the app sends Cancel. */
  LiveReconstruct: 'liveReconstruct',
  /** Calibrate a Ciclop scanner from a staged chessboard sweep or empty-platform
   * laser lines; answers the CiclopCalibration the app keeps. */
  CiclopCalibrate: 'ciclopCalibrate',
  /** Whether depth camera support is built and which sensors are plugged in. */
  DepthSensors: 'depthSensors',
  /** Stop one job (`CancelParams.jobId`) or, with no params, every job. */
  Cancel: 'cancel',
} as const

/**
 * Every request but listBackends and cancel runs as a job (reconstruct,
 * prepareMedia, liveReconstruct, ciclopCalibrate, depthSensors). The app names each with a `jobId` so it can cancel one without
 * stopping the rest, for example ending a live scan while an import runs.
 */
export interface JobParams {
  /** App-chosen id, unique among running jobs. */
  jobId?: string
}

export interface CancelParams {
  /** The job to stop. Omit to stop every job. */
  jobId?: string
}

/**
 * Why a request failed, carried in the JSON-RPC error's `data.kind` so the app
 * picks its guidance from the kind instead of the message text. Mirrors
 * `monocle_sidecar/errors.py`. `timeout` is added by the app when it gives up.
 */
export type ErrorKind =
  | 'internal'
  | 'invalid-params'
  | 'no-frames'
  | 'too-few-frames'
  | 'empty-result'
  | 'missing-component'
  | 'missing-model'
  | 'bad-media'
  | 'out-of-memory'
  /** A scanner device could not be opened or stopped; the message says what to check. */
  | 'device'
  /** A depth recording has no camera poses and markerless tracking is off. */
  | 'no-poses'
  | 'cancelled'
  | 'timeout'

export interface SidecarErrorData {
  kind: ErrorKind
}

/** Parameters for ingesting a dropped-in video or image folder. */
export interface PrepareMediaParams extends JobParams {
  /** Absolute path to a video file or a directory of images. */
  source: string
  /** Directory the selected keyframes are written into as frame_NNNNN.png. */
  framesDir: string
  /** Cap on how many keyframes to keep; sampled evenly and by sharpness. */
  maxFrames?: number
}

/** Result of preparing media: how many keyframes were staged. */
export interface PrepareMediaResult {
  frameCount: number
}

/** Notification methods the sidecar streams back to the app. */
export const SidecarNotification = {
  Progress: 'progress',
  Log: 'log',
  /** A refreshed live-reconstruction mesh is ready to preview. */
  MeshUpdate: 'meshUpdate',
} as const

/** Which driver a depth stream reads: OpenNI2, or the built-in simulation. */
export type DepthSensorSource = 'openni2' | 'fake'

/** A depth sensor plugged in, as OpenNI2 lists it. */
export interface DepthSensorInfo {
  uri: string
  /** A friendly name, e.g. "Orbbec Astra Pro". */
  name: string
  usbVendorId: number
  usbProductId: number
}

export interface DepthSensorsResult {
  /** `not-built`: the OpenNI2 runtime is missing (sidecar/native/openni2/build.sh). */
  runtime: 'ready' | 'not-built'
  sensors: DepthSensorInfo[]
  /** Why listing failed, when it did. */
  error?: string
}

/**
 * What moved during an Object scan, as the user said when starting it.
 * `camera`: the camera circled a still object. `object`: the object turned in
 * front of a still camera; the frames directory then also holds the empty
 * scene as background_NNNNN.png, captured before the object went in.
 */
export type CaptureMotion = 'camera' | 'object'

/** Parameters for a live incremental reconstruction. */
export interface LiveReconstructParams extends JobParams {
  framesDir: string
  outputDir: string
  /** Stage and depth cache shared with the reconstruct that follows; optional. */
  cacheDir?: string
  color?: boolean
  /** What moved; picks the engine. Defaults to `camera`. */
  motion?: CaptureMotion
  /** As `ReconstructParams.markerless`. */
  markerless?: boolean
}

/** A streamed live-reconstruction update: the current mesh and its counts. */
export interface MeshUpdateNote {
  /** Path to the current mesh file (a colored PLY) the app can read. */
  meshPath: string
  vertexCount: number
  triangleCount: number
  /** How many keyframes have been fused so far. */
  frameCount: number
  /** The live job that produced this update, so the app can drop a stopped job's late note. */
  jobId?: string
}

/** What a reconstruction backend can do, so the UI can adapt. */
export interface BackendCapabilities {
  /** Single-image monocular depth. */
  mono: boolean
  /** Multi-view geometry from several frames at once. */
  multiview: boolean
}

export interface BackendInfo {
  id: string
  label: string
  capabilities: BackendCapabilities
  /** SPDX-style license of the model weights, not the code. */
  license: string
  /** False for research or non-commercial weights, so shippable builds can exclude them. */
  commercialUse: boolean
}

export interface HealthResult {
  status: 'starting' | 'ready'
  protocolVersion: number
  torchDevice: string
}

export interface Intrinsics {
  fx: number
  fy: number
  cx: number
  cy: number
  width: number
  height: number
}

/**
 * Reconstruction quality preset. Controls working resolution and the mesh
 * decimation target: `fast` favors speed, `high` favors detail.
 */
export type ReconstructQuality = 'fast' | 'balanced' | 'high'

/**
 * Heavy-path compute device for the sidecar. `auto` picks the best the machine
 * offers (CUDA, then Apple MPS, then CPU); the explicit values force one, which
 * is what the advanced compute lever sends. This is independent of the renderer's
 * WebGPU/WebGL light path.
 */
export type ReconstructDevice = 'auto' | 'cpu' | 'mps' | 'cuda'

/**
 * What product a reconstruction should yield. `mesh` is the watertight TSDF mesh
 * (the printable default). The others are the native Depth Anything 3 outputs:
 * a colored point cloud, a COLMAP sparse model for other tools, or a Gaussian
 * splat. A splat is DA3's learned one on a Giant checkpoint (non-commercial
 * weights, opt-in) or a quick splat made from the depth on any checkpoint;
 * `ReconstructParams.splat` chooses.
 */
export type ReconstructOutput = 'mesh' | 'pointCloud' | 'colmap' | 'gaussian'

/**
 * How a `gaussian` output is made. `learned`: DA3 Giant's splat head (fails on
 * other checkpoints). `quick`: one round Gaussian per confident depth pixel,
 * any checkpoint (`monocle_sidecar/outputs/splat.py`). `auto`: learned where
 * the checkpoint has the head, else quick.
 */
export type SplatSource = 'auto' | 'learned' | 'quick'

/** Options for the `photogrammetry` backend (`monocle_sidecar/backends/photogrammetry.py`). */
export interface PhotogrammetryOptions {
  /** `apple`: Object Capture (macOS 12+, textured). `colmap`: COLMAP cameras
   * and Depth Anything depth, every platform. `auto` (default): apple where
   * it runs. */
  engine?: 'auto' | 'apple' | 'colmap'
  /** Object Capture's detail level. Defaults to `medium`. */
  detail?: 'preview' | 'reduced' | 'medium' | 'full' | 'raw'
  /** The COLMAP engine's depth: `da3` at COLMAP's cameras (needs the DA3
   * pack), `da2` fitted to COLMAP's points, `auto` (default) DA3 when installed. */
  depth?: 'auto' | 'da3' | 'da2'
}

export interface ReconstructParams extends JobParams {
  /** Directory of captured frames the sidecar reads. */
  framesDir: string
  /** Backend id from listBackends. */
  backend: string
  /** Directory the sidecar writes mesh and point-cloud output into. */
  outputDir: string
  /** Folder for cached stage outputs (depth, fused volume, finished mesh), so a
   * rerun of the same frames redoes only what changed. Omit to cache nothing.
   * Backends that do not cache ignore it. */
  cacheDir?: string
  intrinsics?: Intrinsics
  /** Resolution and decimation preset. Defaults to `balanced` when omitted. */
  quality?: ReconstructQuality
  /** Capture and export per-vertex color. */
  color?: boolean
  /** Model checkpoint override for backends that have sizes (Depth Anything 3:
   * `base`, `large`, `giant`, or a Hub repo id / local path). Ignored otherwise. */
  checkpoint?: string
  /** Heavy-path compute device. Defaults to `auto` when omitted. */
  device?: ReconstructDevice
  /** Desired output product. Defaults to `mesh` when omitted. */
  output?: ReconstructOutput
  /** What moved during an Object scan; picks the engine. Defaults to
   * `camera`. Backends other than the walk-around ignore it. */
  motion?: CaptureMotion
  /** The depth model an Object scan of a moving camera runs. Defaults to
   * `auto` (Depth Anything 3 on a GPU, else V2). A turned object always runs
   * V2. Backends other than the walk-around ignore it. */
  depthModel?: DepthModel
  /** Whether a depth recording without camera poses may have them estimated
   * from the depth (Open3D odometry with loop closure). Off when omitted:
   * such a recording then fails with `no-poses`. Recordings with device
   * poses use them either way. */
  markerless?: boolean
  /** Tighten Depth Anything 3's own camera poses with COLMAP and run DA3
   * again at them (`monocle_sidecar/sfm/refine.py`). A moving camera only.
   * On when omitted. */
  refinePoses?: boolean
  /** How a `gaussian` output is made. Defaults to `auto`. */
  splat?: SplatSource
  /** Options for the `ciclop-laser` backend. Ignored by every other backend. */
  ciclop?: CiclopScanOptions
  /** Options for the `photogrammetry` backend. Ignored by every other backend. */
  photogrammetry?: PhotogrammetryOptions
}

/** A laser scan's settings: which calibration, lasers, and scan volume. */
export interface CiclopScanOptions {
  /** From ciclopCalibrate. Null or absent: a stock Ciclop's measurements. */
  calibration?: CiclopCalibration | null
  /** The lasers whose stripes to use. Defaults to both. */
  lasers?: (0 | 1)[]
  /** The scan cylinder, mm. Default 200 across and 200 tall. */
  roiDiameter?: number
  roiHeight?: number
}

/**
 * A Ciclop scanner's calibration, as `monocle_sidecar/ciclop/calibration.py`
 * writes it. Millimeters, OpenCV camera axes; the app stores it as is and
 * reads only `source` and `report` for display.
 */
export interface CiclopCalibration {
  version: 1
  source: 'nominal' | 'chessboard' | 'empty-platform'
  camera: {
    fx: number
    fy: number
    cx: number
    cy: number
    width: number
    height: number
    distortion: number[]
  }
  platform: { rotation: number[][]; translation: number[] }
  lasers: ({ normal: number[]; distance: number; rms: number } | null)[]
  direction: number
  report: CiclopCalibrationReport
}

export interface CiclopCalibrationReport {
  poses?: number
  images?: number
  focal?: number
  turnRate?: number
  circleRms?: number
  lasers?: { points: number; rms: number | null }[]
  warnings?: string[]
}

/** The printed pattern of a chessboard calibration. Horus's: 11 x 6 inner
 * corners, 13 mm squares. */
export interface CiclopPattern {
  columns?: number
  rows?: number
  square?: number
  /** Height of the bottom row of inner corners above the platform, mm. */
  originHeight?: number
}

export interface CiclopCalibrateParams extends JobParams {
  framesDir: string
  method: 'chessboard' | 'empty-platform'
  /** The calibration to refine; absent for a stock Ciclop's. */
  calibration?: CiclopCalibration | null
  pattern?: CiclopPattern
}

/** The user's choice of depth model for an Object scan. Mirrors
 * `monocle_sidecar/pipelines/scan_engine.py` DEPTH_MODELS. */
export type DepthModel = 'auto' | 'da2' | 'da3'

/**
 * Something wrong with a result that still produced a file. `sparse`: very
 * little surface fused, so the views did not agree (dim light, blur, or a
 * subject that moved). Mirrors `monocle_sidecar/finishing/verdict.py`.
 */
export type ScanWarning =
  | 'sparse'
  | 'uncalibrated'
  /** Markerless tracking lost the camera on part of the scan. */
  | 'tracking-gaps'
  /** Markerless tracking found no loop to correct its drift against. */
  | 'unclosed-loop'
  /** A phone recording had frames without a pose; they were left out. */
  | 'missing-poses'
  /** A hand-held depth scan lost tracking for part of it; those frames were
   * left out (`pipelines/given_records.py`). */
  | 'tracking-lost'
  /** Turntable stops where the depth camera read almost nothing. */
  | 'dim-stops'
  /** Depth Anything 3 ran out of GPU memory and Depth Anything V2 built the
   * scan instead (`tracking/fallback.py`); it is not cached. */
  | 'da3-out-of-memory'
  /** COLMAP was there but could not place enough of Depth Anything 3's views,
   * so DA3's own camera poses were used (`monocle_sidecar/sfm/refine.py`). */
  | 'poses-not-refined'
  /** Photogrammetry (COLMAP) placed under 60% of the photos. */
  | 'photos-not-placed'
  /** Object Capture left some photos out. */
  | 'photos-skipped'
  /** Every camera sat within 90 degrees of the subject, so its far side was
   * never seen; typically a self-scan where the camera turned with the
   * person (`monocle_sidecar/finishing/orbit.py`). */
  | 'narrow-orbit'

export interface ReconstructResult {
  /** Primary output file: the mesh (STL) for a mesh result, else the point
   * cloud / splat / COLMAP the output kind produced. */
  meshPath: string
  pointCloudPath?: string
  /** Vertices for a mesh, or points for a point cloud / splat. */
  vertexCount: number
  /** Triangles for a mesh; 0 for point-cloud, COLMAP, and Gaussian outputs. */
  triangleCount: number
  /** True when the output carries color. */
  hasColor?: boolean
  /** The output product this result represents. Defaults to `mesh`. */
  output?: ReconstructOutput
  /**
   * Printed size in millimeters (the STL/3MF scale), x/y/z extent. Monocular
   * capture has no true metric scale, so treat this as an estimate the user can
   * rescale in a slicer. Absent for non-mesh outputs, null for an empty mesh.
   */
  boundingBoxMm?: { x: number; y: number; z: number } | null
  /** True when the size was measured rather than estimated: a laser scan
   * triangulated against a calibration. */
  measured?: boolean
  /** Best file for the 3D viewer: the GLB when color exists, else the STL. */
  previewPath?: string
  /** Problems with the result worth telling the user about. */
  warnings?: ScanWarning[]
  /** For a fused mesh, the 4x4 rigid transform (row-major rows) from the
   * fusion frame, where the recorded camera poses live, to the written files:
   * levelled, turned y up and stood on the origin. Lets anything that checks
   * the scan against its recorded views undo the export placement. */
  exportFromFused?: number[][]
  /** Every format the backend wrote, keyed by a short name. */
  artifacts?: {
    stl?: string
    ply?: string
    glb?: string
    threeMF?: string
    obj?: string
    usdz?: string
    /** Gaussian splat PLY (DA3 gs_ply). */
    gsPly?: string
    /** COLMAP sparse model directory (DA3 colmap). */
    colmap?: string
    /** A coloured point GLB of a splat's centres, for viewers without splats. */
    splatPreview?: string
    /** Photogrammetry with a texture: GLB and OBJ (with MTL and maps). */
    glbTextured?: string
    objTextured?: string
  }
  /** How a splat was made (`gaussian` outputs). */
  splatSource?: 'learned' | 'quick'
  /** The photogrammetry engine that ran. */
  engine?: 'apple' | 'colmap'
  /** The COLMAP photogrammetry engine's depth source. */
  depthSource?: 'da3' | 'da2'
  /** True when the model carries a texture (Object Capture). */
  textured?: boolean
}

export interface ProgressNote {
  /** Stage name, for example "depth", "fuse", "mesh". */
  stage: string
  /** Completion in [0, 1]. */
  ratio: number
  message?: string
}

export interface LogNote {
  level: 'debug' | 'info' | 'warn' | 'error'
  message: string
}
