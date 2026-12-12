/**
 * What the sidecar keeps beside a hand-held scan's fused mesh: the volume,
 * the camera, and every tracked frame's pose (camera to scan frame,
 * row-major 4x4, metres; the scan frame is the first frame's camera). The
 * rebuild starts from these poses, and the finish stage reads where the
 * camera went. Pure, so it is tested without a scan.
 */

import { type GridSpec, type ScanPreset, toRows } from '@monoclejs/fusion'
import type { HandheldScanResult } from '../../workers/fusion/protocol'

export interface HandheldRecordFrame {
  /** The sensor's frame number, as a recording's frames.jsonl numbers it. */
  frame: number
  hostTime: number
  status: HandheldScanResult['frames'][number]['status']
  fused: boolean
  relocalised: boolean
  pose: number[][] | null
  /** Metres to where the middle of the view met the surface, for fused frames. */
  viewDepth: number | null
}

/** The take a scan recorded in its session: its frames, for a rebuild. */
export interface HandheldRecording {
  /** The take's folder in the session's frames. */
  folder: string
  /** Frames written, and frames the disk could not keep up with; null when unknown. */
  frames: number | null
  dropped: number | null
}

/** The finer volume the surface was fused again in. */
export interface HandheldRebuild {
  grid: GridSpec
  truncation: number
  /** Frames fused again. */
  frames: number
}

export interface DepthHandheldRecord {
  version: 1
  preset: ScanPreset
  grid: HandheldScanResult['grid']
  truncation: number
  camera: HandheldScanResult['camera']
  depth: HandheldScanResult['depth']
  engine: 'gpu'
  skipped: number
  frames: HandheldRecordFrame[]
  recording?: HandheldRecording
  rebuild?: HandheldRebuild
}

export function depthHandheldRecord(
  scan: HandheldScanResult,
  extra: { recording?: HandheldRecording; rebuild?: HandheldRebuild } = {},
): DepthHandheldRecord {
  return {
    version: 1,
    preset: scan.preset,
    grid: scan.grid,
    truncation: scan.truncation,
    camera: scan.camera,
    depth: scan.depth,
    engine: scan.engine,
    skipped: scan.skipped,
    frames: scan.frames.map((entry) => ({
      ...entry,
      pose: entry.pose ? toRows(Float64Array.from(entry.pose)) : null,
    })),
    ...(extra.recording ? { recording: extra.recording } : {}),
    ...(extra.rebuild ? { rebuild: extra.rebuild } : {}),
  }
}

/** A scan's totals, for the panel once it is done. */
export interface HandheldSummary {
  frames: number
  fused: number
  /** Frames tracking could not place. */
  unplaced: number
  /** Seconds from the first frame to the last. */
  seconds: number
}

export function handheldSummary(scan: HandheldScanResult): HandheldSummary {
  const frames = scan.frames
  const first = frames[0]
  const last = frames[frames.length - 1]
  return {
    frames: frames.length,
    fused: frames.filter((entry) => entry.fused).length,
    unplaced: frames.filter((entry) => entry.pose === null).length,
    seconds: first && last ? Math.max(0, last.hostTime - first.hostTime) : 0,
  }
}
