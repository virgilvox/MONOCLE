import { describe, expect, it } from 'vitest'
import { buildPyramid } from '../camera/preprocess'
import { identity, multiply, poseDistance, type Mat4 } from '../math/mat4'
import { axisRotationTwist, expTwist } from '../math/se3'
import {
  orbitPose,
  renderDepth,
  TABLETOP_CENTRE,
  tabletopScene,
  testCamera,
} from '../testing/scenes'
import { cubeAround } from '../volume/grid'
import { DEFAULT_INTEGRATE_OPTIONS, TsdfVolume } from '../volume/tsdfVolume'
import { DEFAULT_TRACK_OPTIONS, trackSdf } from './sdfTracker'

const k = testCamera(320, 240)
const scene = tabletopScene()
const truncation = 0.012
const integrateOptions = { ...DEFAULT_INTEGRATE_OPTIONS, truncation }
const trackOptions = { ...DEFAULT_TRACK_OPTIONS, truncation }
const DEG = Math.PI / 180

/** A 2 mm volume holding the scene as seen from each of `poses`. */
function fusedVolume(poses: Mat4[]): TsdfVolume {
  const volume = new TsdfVolume(cubeAround(TABLETOP_CENTRE, 0.32, 160))
  for (const pose of poses) volume.integrate(renderDepth(scene, k, pose), k, pose, integrateOptions)
  return volume
}

function track(volume: TsdfVolume, truth: Mat4, start: Mat4, options = trackOptions) {
  const result = trackSdf(volume, buildPyramid(renderDepth(scene, k, truth), 3), k, start, options)
  return { result, error: poseDistance(result.pose, truth) }
}

describe('SDF tracking', () => {
  const seen = [orbitPose(0), orbitPose(-0.1), orbitPose(0.1)]
  const volume = fusedVolume(seen)

  it('stays put when the camera did not move', () => {
    const { error } = track(volume, seen[0], seen[0])
    expect(error.distance).toBeLessThan(0.0005)
    expect(error.angle).toBeLessThan(0.05 * DEG)
  })

  it('recovers a small hand-held motion', () => {
    const truth = multiply(expTwist([0.008, -0.004, 0.006, 0.01, -0.012, 0.006]), orbitPose(0.04))
    const { result, error } = track(volume, truth, seen[0])
    expect(result.solved).toBe(true)
    expect(error.distance).toBeLessThan(0.0006)
    expect(error.angle).toBeLessThan(0.06 * DEG)
    expect(result.residuals / result.validPixels).toBeGreaterThan(0.05)
    expect(result.rms).toBeLessThan(0.002)
    expect(result.conditioning).toBeGreaterThan(0)
  })

  it('recovers a 5 degree step around the object', () => {
    const { error } = track(volume, orbitPose(0.12), orbitPose(0.035))
    expect(error.distance).toBeLessThan(0.0006)
    expect(error.angle).toBeLessThan(0.05 * DEG)
  })

  it('solves only the turntable angle when told the axis', () => {
    // The object turns about the vertical line through its centre; in the
    // object's frame the camera turns the other way about the same line.
    const axis: [number, number, number] = [0, -1, 0]
    const point = TABLETOP_CENTRE
    const truth = multiply(expTwist(axisRotationTwist(axis, point, 0.06)), seen[0])
    const { error } = track(volume, truth, seen[0], {
      ...trackOptions,
      motion: { kind: 'turntable', axis, point },
    })
    expect(error.angle).toBeLessThan(0.1 * DEG)
    // 0.1 degree about an axis 0.7 m from the camera moves it about 1.2 mm.
    expect(error.distance).toBeLessThan(0.0013)
  })

  it('reports no solve when the frame sees nothing of the volume', () => {
    const empty = new TsdfVolume(cubeAround([0, 0, 3], 0.1, 16))
    const depth = renderDepth(scene, k, identity())
    const result = trackSdf(empty, buildPyramid(depth, 3), k, identity(), trackOptions)
    expect(result.solved).toBe(false)
    expect(result.residuals).toBe(0)
  })
})
