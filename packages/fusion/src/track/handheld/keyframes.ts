/**
 * Keyframes of a hand-held scan: a pose and a depth thumbnail every so many
 * centimetres or degrees of camera motion, kept for relocalisation.
 */

import { poseDistance, type Mat4 } from '../../math/mat4'
import { thumbnailDistance, type DepthThumbnail } from './thumbnail'

export interface Keyframe {
  index: number
  pose: Mat4
  thumb: DepthThumbnail
}

export interface KeyframeSpacing {
  /** Metres of camera travel between keyframes. */
  distance: number
  /** Radians of camera turn between keyframes. */
  angle: number
  /** Most keyframes kept; past it every other one is dropped. */
  max: number
}

export class KeyframeStore {
  private readonly frames: Keyframe[] = []

  constructor(private readonly spacing: KeyframeSpacing) {}

  get size(): number {
    return this.frames.length
  }

  /** Add the frame if the camera moved far enough from the latest keyframe. */
  consider(index: number, pose: Mat4, thumb: () => DepthThumbnail): boolean {
    const latest = this.frames[this.frames.length - 1]
    if (latest) {
      const { distance, angle } = poseDistance(latest.pose, pose)
      if (distance < this.spacing.distance && angle < this.spacing.angle) return false
    }
    this.frames.push({ index, pose, thumb: thumb() })
    if (this.frames.length > this.spacing.max) {
      for (let i = this.frames.length - 2; i > 0; i -= 2) this.frames.splice(i, 1)
    }
    return true
  }

  /** The `count` keyframes whose thumbnails look most like `thumb`, nearest first. */
  ranked(thumb: DepthThumbnail, count: number): Keyframe[] {
    return this.frames
      .map((frame) => ({ frame, d: thumbnailDistance(frame.thumb, thumb) }))
      .filter((e) => Number.isFinite(e.d))
      .sort((a, b) => a.d - b.d)
      .slice(0, count)
      .map((e) => e.frame)
  }
}
