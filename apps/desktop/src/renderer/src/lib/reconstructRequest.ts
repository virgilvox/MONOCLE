/**
 * Build the requests the capture store sends to the sidecar. Pure, so what a
 * scan or an import actually asks for is pinned down by tests without a store
 * or window.api.
 */

import type {
  CaptureMotion,
  CiclopScanOptions,
  DepthModel,
  PhotogrammetryOptions,
  ReconstructDevice,
  ReconstructOutput,
  SplatSource,
} from '@monoclejs/protocol'
import type { ReconstructRequest } from '../../../shared/ipc'
import { mayRunDa3 } from './scanEngine'
import type { Quality } from './presets'

/** The dependency-free backend the pipeline smoke test runs. */
export const SYNTHETIC_BACKEND = 'synthetic'
/** The Ciclop laser scan: no model, the scanner's own triangulation. */
export const CICLOP_LASER_BACKEND = 'ciclop-laser'
/** Photogrammetry: Object Capture on a Mac, COLMAP elsewhere. */
export const PHOTOGRAMMETRY_BACKEND = 'photogrammetry'

/** Keyframes an import keeps when the preset sets no target of its own. */
export const DEFAULT_IMPORT_FRAMES = 40

/** The resolved settings a scan reconstructs with. */
export interface ScanRequestSettings {
  backend: string
  quality: Quality
  color: boolean
  /** The DA3 checkpoint size; sent only when the backend is Depth Anything 3. */
  checkpoint: string
  device: ReconstructDevice
  output: ReconstructOutput
  depthModel: DepthModel
  /** Estimate camera poses from depth when a recording has none. */
  markerless: boolean
  /** Refine Depth Anything 3's camera positions with COLMAP. */
  refinePoses: boolean
  /** How a Gaussian splat is made. */
  splat: SplatSource
  /** The Photogrammetry method's options. */
  photogrammetry: PhotogrammetryOptions
}

/** The capture being reconstructed. */
export interface ScanRequestCapture {
  sessionId: string | null
  /** What moved while its frames were taken. */
  motion: CaptureMotion
}

/**
 * The request for reconstructing a capture. The checkpoint goes only to Depth
 * Anything 3, the one backend with sizes, and the Ciclop options only to the
 * laser backend; `ciclopOptions` is called only then, so a scan that does not
 * use the Ciclop never reads its settings.
 */
export function scanRequest(
  settings: ScanRequestSettings,
  capture: ScanRequestCapture,
  ciclopOptions: () => CiclopScanOptions,
): ReconstructRequest {
  return {
    backend: settings.backend,
    quality: settings.quality,
    color: settings.color,
    // Only a scan that may run Depth Anything 3 has a size to choose (the
    // COLMAP photogrammetry engine may run it for depth too).
    checkpoint:
      mayRunDa3(settings.backend, settings.depthModel, capture.motion) ||
      settings.backend === PHOTOGRAMMETRY_BACKEND
        ? settings.checkpoint
        : undefined,
    device: settings.device,
    output: settings.output,
    sessionId: capture.sessionId ?? undefined,
    motion: capture.motion,
    depthModel: settings.depthModel,
    markerless: settings.markerless,
    refinePoses: settings.refinePoses,
    splat: settings.output === 'gaussian' ? settings.splat : undefined,
    ciclop: settings.backend === CICLOP_LASER_BACKEND ? { ...ciclopOptions() } : undefined,
    photogrammetry:
      settings.backend === PHOTOGRAMMETRY_BACKEND ? { ...settings.photogrammetry } : undefined,
  }
}

/** The pipeline smoke test: the known synthetic mesh, no camera, no color. */
export function syntheticRequest(quality: Quality, device: ReconstructDevice): ReconstructRequest {
  return {
    backend: SYNTHETIC_BACKEND,
    quality,
    color: false,
    device,
    output: 'mesh',
  }
}

/**
 * How many keyframes an import keeps: the caller's budget when given, else the
 * preset's target (one for the snapshot), else a multi-view default.
 */
export function importFrameBudget(maxFrames: number | undefined, targetFrames: number): number {
  return maxFrames ?? (targetFrames > 0 ? targetFrames : DEFAULT_IMPORT_FRAMES)
}
