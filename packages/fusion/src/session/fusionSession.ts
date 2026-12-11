/**
 * One scan: depth frames in, each placed by the scan's pose source and fused
 * by a backend (the GPU engine in the app, the CPU reference in tests).
 *
 * The pose sources here hand poses in; none estimates one. That is design
 * rule 1 of docs/FUSION-PLAN.md, which keeps the default scan modes outside
 * the tracking patents: a turntable scan takes its pose from the motor angle
 * about the calibrated axis, and a recording or a marker mat supplies its
 * own. Markerless tracking will be a separate, opt-in source.
 */

import type { Mat4 } from '../math/mat4'
import type { MeshData } from '../mesh/surfaceNets'
import { type CylinderCrop, type TurntableAxis, turntablePose } from '../pose/turntable'
import type { FusionBackend, MeshRequest } from './backend'

export type PoseSource =
  /** Each frame carries its pose: a phone's own tracking, or the marker mat. */
  | { kind: 'given' }
  /** The pose follows from the motor angle; pixels outside `crop` are dropped. */
  | { kind: 'turntable'; axis: TurntableAxis; crop: CylinderCrop }

export interface SessionFrame {
  /** Increasing frame number from the sensor. */
  index: number
  raw: Uint16Array
  /** Camera to volume, for the `given` source. */
  pose?: Mat4
  /** The platter's angle in degrees when the frame was taken, for `turntable`. */
  degrees?: number
}

export type SkipReason = 'no pose' | 'no angle' | 'stale'

export interface FrameOutcome {
  index: number
  fused: boolean
  /** The pose the frame was fused at, or null when it was skipped. */
  pose: Mat4 | null
  skipped?: SkipReason
}

export interface SessionStats {
  received: number
  fused: number
  skipped: Record<SkipReason, number>
}

export class FusionSession {
  readonly backend: FusionBackend
  readonly source: PoseSource
  private lastIndex = -Infinity
  private last: Mat4 | null = null
  private counts: SessionStats = emptyStats()

  constructor(backend: FusionBackend, source: PoseSource) {
    this.backend = backend
    this.source = source
  }

  /** Place and fuse one frame. A frame no newer than the last one is skipped. */
  addFrame(frame: SessionFrame): FrameOutcome {
    this.counts.received++
    if (frame.index <= this.lastIndex) return this.skip(frame, 'stale')
    const source = this.source
    let pose: Mat4
    if (source.kind === 'turntable') {
      if (frame.degrees === undefined || !Number.isFinite(frame.degrees)) {
        return this.skip(frame, 'no angle')
      }
      pose = turntablePose(source.axis, frame.degrees)
      this.backend.integrate(frame.raw, pose, { axis: source.axis, cylinder: source.crop })
    } else {
      if (!frame.pose) return this.skip(frame, 'no pose')
      pose = frame.pose
      this.backend.integrate(frame.raw, pose)
    }
    this.lastIndex = frame.index
    this.last = pose
    this.counts.fused++
    return { index: frame.index, fused: true, pose }
  }

  /** The pose of the last fused frame, for the preview camera. */
  get lastPose(): Mat4 | null {
    return this.last
  }

  get stats(): SessionStats {
    return { ...this.counts, skipped: { ...this.counts.skipped } }
  }

  extractMesh(request?: MeshRequest): Promise<MeshData> {
    return this.backend.extractMesh(request)
  }

  /** Empty the volume and start counting again. */
  reset(): void {
    this.backend.reset()
    this.lastIndex = -Infinity
    this.last = null
    this.counts = emptyStats()
  }

  private skip(frame: SessionFrame, reason: SkipReason): FrameOutcome {
    this.counts.skipped[reason]++
    return { index: frame.index, fused: false, pose: null, skipped: reason }
  }
}

function emptyStats(): SessionStats {
  return { received: 0, fused: 0, skipped: { 'no pose': 0, 'no angle': 0, stale: 0 } }
}
