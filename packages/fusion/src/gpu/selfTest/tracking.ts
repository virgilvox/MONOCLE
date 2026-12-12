/**
 * Self-test scenario: markerless tracking. The tabletop still life is fused
 * from its first view at the true pose, then the camera orbits and the GPU
 * tracker follows it frame by frame from a deliberately wrong start (the
 * constant-velocity prediction pushed off by `kick`), fusing as it goes.
 * The tracked poses are checked against the orbit's true poses.
 *
 * The rendered depth has no noise, so the tracker runs as it would on a
 * clean sensor: every input pixel and no bilateral smoothing. With the
 * default smoothing, built for Kinect-class noise, the orbit drifts to about
 * 12 mm in 30 frames, because smoothing a noise-free surface only moves it.
 */

import { DEFAULT_DEPTH_INPUT } from '../../camera/depthInput'
import type { Intrinsics } from '../../camera/intrinsics'
import { invertRigid, multiply, poseDistance, type Mat4 } from '../../math/mat4'
import { applyTwist } from '../../math/se3'
import { orbitPose, renderDepth, tabletopScene, TABLETOP_CENTRE } from '../../testing/scenes'
import { cubeAround } from '../../volume/grid'
import { DEFAULT_INTEGRATE_OPTIONS } from '../../volume/tsdfVolume'
import { GpuFusion } from '../gpuFusion'
import { GpuTracker } from '../tracker/gpuTracker'
import { DEFAULT_GPU_TRACK_OPTIONS, type GpuTrackOptions } from '../tracker/options'
import type { Checker } from './checks'

/** Tracker settings for noise-free depth. */
export const CLEAN_DEPTH_TRACKING: GpuTrackOptions = {
  ...DEFAULT_GPU_TRACK_OPTIONS,
  inputHalvings: 0,
  bilateral: { ...DEFAULT_GPU_TRACK_OPTIONS.bilateral, radius: 0 },
}

export const TRACKING_LIMITS = {
  /** Worst position error over the orbit, metres (1.7 mm measured on an M1). */
  maxDistance: 0.003,
  /** Worst rotation error over the orbit, radians (0.25 degrees; 0.075 measured). */
  maxAngle: 0.0044,
  /** Every frame after the first should grade good on clean synthetic depth. */
  minGoodShare: 0.95,
} as const

export async function checkTracking(
  device: GPUDevice,
  checker: Checker,
  options: { frames: number; degreesPerFrame: number; kick: number; k: Intrinsics },
): Promise<void> {
  const { frames, degreesPerFrame, kick, k } = options
  const scope = checker.scope('tracking')
  const scene = tabletopScene()
  const grid = cubeAround(TABLETOP_CENTRE, 0.6, 128)
  const fuse = { ...DEFAULT_INTEGRATE_OPTIONS, truncation: 4 * grid.voxelSize }
  const gpu = await GpuFusion.create(device, {
    grid,
    camera: k,
    depth: { ...DEFAULT_DEPTH_INPUT, minDepth: 0.1 },
    fuse,
  })
  const tracker = await GpuTracker.create(gpu.trackingLink(), CLEAN_DEPTH_TRACKING)
  const raw = (pose: Mat4) =>
    Uint16Array.from(renderDepth(scene, k, pose).data, (z) => Math.round(z * 1000))
  try {
    const truth = (f: number) => orbitPose((f * degreesPerFrame * Math.PI) / 180)
    gpu.integrate(raw(truth(0)), truth(0))
    const poses: Mat4[] = [truth(0)]
    let worstDistance = 0
    let worstAngle = 0
    let good = 0
    let trackMs = 0
    for (let f = 1; f < frames; f++) {
      const last = poses[poses.length - 1]
      const before = poses[poses.length - 2] ?? last
      const predicted = multiply(last, multiply(invertRigid(before), last))
      const sign = f % 2 === 0 ? 1 : -1
      const initial = applyTwist([kick * sign, kick, 0, 0, (kick / 0.5) * sign, 0], predicted)
      const frame = raw(truth(f))
      const t0 = performance.now()
      const outcome = await tracker.track(frame, initial, true)
      trackMs += performance.now() - t0
      poses.push(outcome.pose)
      if (outcome.status === 'good') good++
      const error = poseDistance(truth(f), outcome.pose)
      worstDistance = Math.max(worstDistance, error.distance)
      worstAngle = Math.max(worstAngle, error.angle)
    }
    scope.check('worst position error (m)', worstDistance, TRACKING_LIMITS.maxDistance)
    scope.check('worst rotation error (rad)', worstAngle, TRACKING_LIMITS.maxAngle)
    scope.check('frames not graded good', 1 - good / (frames - 1), 1 - TRACKING_LIMITS.minGoodShare)
    scope.note('track and fuse ms per frame', trackMs / (frames - 1))
  } finally {
    tracker.destroy()
    gpu.destroy()
  }
}
