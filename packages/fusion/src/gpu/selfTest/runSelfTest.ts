/**
 * Runs the GPU engine and the CPU reference on the same frames and checks
 * that they agree. Used by the Electron parity harness on the dev machine
 * (CI has no GPU) and meant for an in-app "check my GPU" button.
 *
 * The scenes are analytic, so the check also measures how close the GPU mesh
 * sits to the true surface, not only to the CPU result.
 */

import type { Intrinsics } from '../../camera/intrinsics'
import { testCamera } from '../../testing/scenes'
import { Checker, type SelfTestCheck } from './checks'
import { checkColourTracking } from './colourTracking'
import { checkOrbit } from './orbit'
import { checkTracking } from './tracking'
import { checkTurntable } from './turntable'

export { SELF_TEST_LIMITS } from './checks'
export type { SelfTestCheck } from './checks'

export interface SelfTestOptions {
  /** Voxels per side of the orbit scenario's volume. */
  dims?: number
  /** Views around the orbit scenario. */
  frames?: number
  camera?: Intrinsics
  /** Stops in the turntable scenario's turn. */
  turntableSteps?: number
  /** Frames in the tracking scenario's orbit; 0 skips it. */
  trackingFrames?: number
}

export interface SelfTestReport {
  passed: boolean
  checks: SelfTestCheck[]
  /** Measurements reported without a limit, for the record. */
  info: Record<string, number>
}

export async function runGpuSelfTest(
  device: GPUDevice,
  options: SelfTestOptions = {},
): Promise<SelfTestReport> {
  const checker = new Checker()
  await checkOrbit(device, checker, {
    dims: options.dims ?? 128,
    frames: options.frames ?? 8,
    k: options.camera ?? testCamera(320, 240),
  })
  await checkTurntable(device, checker, { voxelSize: 0.003, steps: options.turntableSteps ?? 8 })
  const trackingFrames = options.trackingFrames ?? 30
  if (trackingFrames > 0) {
    await checkTracking(device, checker, {
      frames: trackingFrames,
      degreesPerFrame: 1.5,
      kick: 0.005,
      k: testCamera(320, 240),
    })
    await checkColourTracking(device, checker, {
      frames: trackingFrames,
      kick: 0.005,
      k: testCamera(320, 240),
    })
  }
  const { checks, info } = checker
  return { passed: checks.every((c) => c.passed), checks, info }
}
