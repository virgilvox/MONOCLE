/**
 * A hand-held depth scan, frame by frame: predict the camera, track it
 * against the volume, fuse what tracked well, notice when tracking is lost
 * and find the camera again.
 *
 * The policy follows InfiniTAM and ElasticFusion: fuse only frames graded
 * good; keep tracking through poor frames without fusing them; after
 * `lostAfter` failed frames in a row the camera is lost; to relocalise, try
 * the last good pose and then the keyframes whose depth thumbnails look most
 * like the current frame, and accept a start that tracks to a good grade;
 * after relocalising, wait `settleFrames` good frames before fusing again so
 * a wrong relocalisation cannot smear the model.
 *
 * Every frame is reported with its pose (or null while lost), so the caller
 * can record it for the offline rebuild.
 */

import { invertRigid, multiply, type Mat4 } from '../../math/mat4'
import { scaleMotion } from '../../math/se3'
import type { TrackOutcome, TrackStatus } from '../outcome'
import { KeyframeStore, type KeyframeSpacing } from './keyframes'
import { thumbnail } from './thumbnail'

/** RGBA bytes registered to the depth frame, pixel for pixel. */
export type FrameColour = Uint8Array | Uint8ClampedArray

/** The engine a session drives: the GPU tracker in the app, a fake in tests. */
export interface TrackerPort {
  /** Fuse a frame at a known pose (the scan's first frame). */
  fuseAt(raw: Uint16Array, pose: Mat4, colour?: FrameColour): void | Promise<void>
  /**
   * Upload and track a new frame from `initial`; fuse it if good and `fuse`.
   * `colour` is the frame's RGBA image registered to the depth, if any.
   */
  track(raw: Uint16Array, initial: Mat4, fuse: boolean, colour?: FrameColour): Promise<TrackOutcome>
  /** Track the last uploaded frame again from `initial`, never fusing. */
  retrack(initial: Mat4): Promise<TrackOutcome>
}

export interface HandheldOptions {
  /** Failed frames in a row before the camera counts as lost. */
  lostAfter: number
  /** Good frames after relocalising before fusing resumes. */
  settleFrames: number
  keyframes: KeyframeSpacing
  /** Keyframes tried per lost frame. */
  candidates: number
  /** Metres per raw depth unit, for thumbnails. */
  depthScale: number
  /**
   * How much of the last frame-to-frame motion the next prediction repeats:
   * 1 is constant velocity, 0 starts every frame where the last one ended.
   */
  velocity: number
}

export const DEFAULT_HANDHELD_OPTIONS: HandheldOptions = {
  lostAfter: 5,
  settleFrames: 10,
  keyframes: { distance: 0.1, angle: (10 * Math.PI) / 180, max: 400 },
  candidates: 4,
  depthScale: 0.001,
  velocity: 1,
}

export type FrameStatus = TrackStatus | 'first' | 'lost'

export interface HandheldFrame {
  index: number
  /** Camera to world, or null when this frame's pose is not known. */
  pose: Mat4 | null
  status: FrameStatus
  fused: boolean
  /** The camera was found again on this frame. */
  relocalised: boolean
  outcome: TrackOutcome | null
}

/**
 * Repeat `velocity` times the last frame-to-frame motion, in the camera's
 * frame: 1 is constant velocity, 0 holds the last pose.
 */
export function predictPose(last: Mat4, before: Mat4 | null, velocity = 1): Mat4 {
  if (!before || velocity === 0) return last
  const delta = multiply(invertRigid(before), last)
  return multiply(last, velocity === 1 ? delta : scaleMotion(delta, velocity))
}

export class HandheldSession {
  private last: Mat4
  private before: Mat4 | null = null
  private failed = 0
  private settle = 0
  private lost = false
  private next = 0
  private readonly keyframes: KeyframeStore

  constructor(
    private readonly port: TrackerPort,
    private readonly firstPose: Mat4,
    private readonly size: { width: number; height: number },
    private readonly options: HandheldOptions = DEFAULT_HANDHELD_OPTIONS,
  ) {
    this.last = firstPose
    this.keyframes = new KeyframeStore(options.keyframes)
  }

  get state(): 'tracking' | 'lost' {
    return this.lost ? 'lost' : 'tracking'
  }

  /** The latest pose the session trusts. */
  get lastPose(): Mat4 {
    return this.last
  }

  get keyframeCount(): number {
    return this.keyframes.size
  }

  async addFrame(raw: Uint16Array, colour?: FrameColour): Promise<HandheldFrame> {
    const index = this.next++
    if (index === 0) {
      await this.port.fuseAt(raw, this.firstPose, colour)
      this.keyframes.consider(index, this.firstPose, () => this.thumb(raw))
      return {
        index,
        pose: this.firstPose,
        status: 'first',
        fused: true,
        relocalised: false,
        outcome: null,
      }
    }
    if (this.lost) return this.relocalise(index, raw, colour)

    const initial = predictPose(this.last, this.before, this.options.velocity)
    const outcome = await this.port.track(raw, initial, this.settle === 0, colour)
    if (outcome.status === 'failed') {
      this.failed++
      this.before = null
      if (this.failed >= this.options.lostAfter) this.lost = true
      return { index, pose: null, status: 'failed', fused: false, relocalised: false, outcome }
    }
    this.accept(index, raw, outcome)
    return {
      index,
      pose: outcome.pose,
      status: outcome.status,
      fused: outcome.fused,
      relocalised: false,
      outcome,
    }
  }

  private accept(index: number, raw: Uint16Array, outcome: TrackOutcome): void {
    this.failed = 0
    this.before = this.last
    this.last = outcome.pose
    if (outcome.status === 'good') {
      if (this.settle > 0) this.settle--
      this.keyframes.consider(index, outcome.pose, () => this.thumb(raw))
    }
  }

  private async relocalise(
    index: number,
    raw: Uint16Array,
    colour?: FrameColour,
  ): Promise<HandheldFrame> {
    // Uploads the frame and tries where the camera was last seen.
    let found = await this.port.track(raw, this.last, false, colour)
    if (found.status !== 'good') {
      const candidates = this.keyframes.ranked(this.thumb(raw), this.options.candidates)
      for (const keyframe of candidates) {
        const outcome = await this.port.retrack(keyframe.pose)
        if (outcome.status === 'good') {
          found = outcome
          break
        }
      }
    }
    if (found.status !== 'good') {
      return { index, pose: null, status: 'lost', fused: false, relocalised: false, outcome: found }
    }
    this.lost = false
    this.settle = this.options.settleFrames
    this.before = null
    this.failed = 0
    this.last = found.pose
    return {
      index,
      pose: found.pose,
      status: 'good',
      fused: false,
      relocalised: true,
      outcome: found,
    }
  }

  private thumb(raw: Uint16Array) {
    return thumbnail(raw, this.size.width, this.size.height, this.options.depthScale)
  }
}
