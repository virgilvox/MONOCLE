import { describe, expect, it } from 'vitest'
import { multiply, type Mat4, type Vec3 } from '../math/mat4'
import { expTwist } from '../math/se3'
import { absoluteTrajectoryError, alignRigid, relativePoseError } from './trajectory'

/** A wandering camera path with turns, so the alignment is well posed. */
function path(n: number): Mat4[] {
  return Array.from({ length: n }, (_, i) =>
    expTwist([
      0.3 * Math.sin(i / 7),
      0.05 * i,
      0.2 * Math.cos(i / 5),
      0.01 * i,
      0.03 * i,
      -0.02 * i,
    ]),
  )
}

const offset = expTwist([1, -2, 0.5, 0.3, -0.7, 1.1])

describe('trajectory error', () => {
  it('recovers a rigid transform between matched points', () => {
    const truth = path(20).map((p) => [p[12], p[13], p[14]] as Vec3)
    const moved = path(20).map((p) => {
      const q = multiply(offset, p)
      return [q[12], q[13], q[14]] as Vec3
    })
    const { rotation, translation } = alignRigid(moved, truth)
    for (let i = 0; i < truth.length; i++) {
      for (let a = 0; a < 3; a++) {
        const v =
          rotation[a * 3] * moved[i][0] +
          rotation[a * 3 + 1] * moved[i][1] +
          rotation[a * 3 + 2] * moved[i][2]
        expect(v + translation[a]).toBeCloseTo(truth[i][a], 9)
      }
    }
    expect(() => alignRigid(truth.slice(0, 2), truth.slice(0, 2))).toThrow()
  })

  it('scores a rigidly moved copy of the truth as perfect', () => {
    const truth = path(40)
    const estimate = truth.map((p) => multiply(offset, p))
    const ate = absoluteTrajectoryError(estimate, truth)
    expect(ate.count).toBe(40)
    expect(ate.rmse).toBeLessThan(1e-9)
    const rpe = relativePoseError(estimate, truth, 5)
    expect(rpe.translation.max).toBeLessThan(1e-9)
    expect(rpe.rotation.max).toBeLessThan(1e-7) // acos resolution near zero
  })

  it('skips frames without an estimate', () => {
    const truth = path(30)
    const estimate: (Mat4 | null)[] = truth.map((p, i) => (i % 3 === 0 ? null : p))
    expect(absoluteTrajectoryError(estimate, truth).count).toBe(20)
    expect(relativePoseError(estimate, truth, 1).translation.count).toBe(10)
  })

  it('measures a constant offset as that offset, and drift per gap', () => {
    const truth = path(30)
    // A 2 cm shift on every other frame cannot be aligned away.
    const estimate = truth.map((p, i) => (i % 2 ? multiply(expTwist([0.02, 0, 0, 0, 0, 0]), p) : p))
    const ate = absoluteTrajectoryError(estimate, truth)
    expect(ate.rmse).toBeGreaterThan(0.005)
    expect(ate.rmse).toBeLessThan(0.02)
    const drift = truth.map((p, i) => multiply(expTwist([0.001 * i, 0, 0, 0, 0, 0]), p))
    const rpe = relativePoseError(drift, truth, 10)
    expect(rpe.translation.median).toBeCloseTo(0.01, 6)
  })
})
