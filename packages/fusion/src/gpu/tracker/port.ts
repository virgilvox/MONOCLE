/**
 * The GPU tracker as the hand-held session's `TrackerPort`: the session
 * decides what to track and fuse, the tracker does it on the GPU.
 */

import type { TrackerPort } from '../../track/handheld/handheldSession'
import type { GpuTracker } from './gpuTracker'

export function gpuTrackerPort(tracker: GpuTracker): TrackerPort {
  return {
    fuseAt: (raw, pose, colour) => tracker.fuseAt(raw, pose, colour),
    track: (raw, initial, fuse, colour) => tracker.track(raw, initial, fuse, colour),
    retrack: (initial) => tracker.retrack(initial),
  }
}
