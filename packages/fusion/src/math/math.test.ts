import { describe, expect, it } from 'vitest'
import {
  fromRowMajor,
  toRows,
  identity,
  invertRigid,
  multiply,
  orthonormalised,
  poseDistance,
  rotationAngle,
  transformPoint,
} from './mat4'
import {
  NormalEquations,
  choleskySolve,
  hIndex,
  smallestEigenvalue,
  solveStep,
  unpackHessian,
} from './normalEquations'
import { axisRotationTwist, expTwist, scaleMotion } from './se3'

function close(a: ArrayLike<number>, b: ArrayLike<number>, tol = 1e-9): void {
  expect(a.length).toBe(b.length)
  for (let i = 0; i < a.length; i++) expect(Math.abs(a[i] - b[i])).toBeLessThan(tol)
}

describe('mat4', () => {
  it('stores column-major and reads row-major text', () => {
    const m = fromRowMajor([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0, 0, 0, 1])
    expect(m[12]).toBe(4) // row 0, column 3: the x translation
    expect(m[1]).toBe(5) // row 1, column 0
  })

  it('writes a pose back as rows', () => {
    const rows = [
      [1, 2, 3, 4],
      [5, 6, 7, 8],
      [9, 10, 11, 12],
      [0, 0, 0, 1],
    ]
    expect(toRows(fromRowMajor(rows.flat()))).toEqual(rows)
  })

  it('inverts a rigid transform', () => {
    const pose = multiply(expTwist([0.1, -0.2, 0.3, 0.2, 0.4, -0.1]), identity())
    close(multiply(pose, invertRigid(pose)), identity(), 1e-12)
  })

  it('measures pose distance as angle and translation', () => {
    const a = expTwist([0, 0, 0, 0, 0, 0.3])
    const b = multiply(a, expTwist([0.03, 0.04, 0, 0, 0, 0]))
    const d = poseDistance(a, b)
    expect(d.angle).toBeCloseTo(0, 9)
    expect(d.distance).toBeCloseTo(0.05, 9)
  })
})

describe('se3', () => {
  it('maps the zero twist to identity', () => {
    close(expTwist([0, 0, 0, 0, 0, 0]), identity())
  })

  it('rotates by the twist angle about its axis', () => {
    const m = expTwist([0, 0, 0, 0, 0, Math.PI / 2])
    close(transformPoint(m, [1, 0, 0]), [0, 1, 0], 1e-12)
    expect(rotationAngle(m)).toBeCloseTo(Math.PI / 2, 12)
  })

  it('is continuous through the small-angle series', () => {
    const tiny = expTwist([0.01, 0, 0, 0, 0, 1e-7])
    const small = expTwist([0.01, 0, 0, 0, 0, 2e-6])
    expect(Math.abs(tiny[12] - small[12])).toBeLessThan(1e-8)
  })

  it('composes twists along one axis additively', () => {
    const xi = [0.1, 0.2, -0.1, 0.3, -0.2, 0.1]
    const half = xi.map((x) => x / 2)
    close(multiply(expTwist(half), expTwist(half)), expTwist(xi), 1e-12)
  })

  it('rotates about an axis through a point', () => {
    const twist = axisRotationTwist([0, 1, 0], [0, 0, 1], Math.PI)
    // Half a turn about the vertical line through (0, 0, 1) takes the origin to (0, 0, 2).
    close(transformPoint(expTwist(twist), [0, 0, 0]), [0, 0, 2], 1e-12)
    // A point on the axis stays put.
    close(transformPoint(expTwist(twist), [0, 5, 1]), [0, 5, 1], 1e-12)
  })
})

describe('normal equations', () => {
  it('packs the upper triangle row by row', () => {
    expect(hIndex(0, 0)).toBe(0)
    expect(hIndex(0, 5)).toBe(5)
    expect(hIndex(1, 1)).toBe(6)
    expect(hIndex(5, 5)).toBe(20)
  })

  it('recovers the least-squares solution of a linear problem', () => {
    // r_i = a_i . x - b_i with a known x; the step from 0 should be x.
    const truth = [0.1, -0.2, 0.05, 0.3, 0.01, -0.07]
    const ne = new NormalEquations()
    let seed = 1
    const rand = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
    for (let i = 0; i < 200; i++) {
      const a = Array.from({ length: 6 }, rand)
      const b = a.reduce((s, v, j) => s + v * truth[j], 0)
      // At x = 0 the residual is -b.
      ne.add(a, -b, 1)
    }
    const step = solveStep(ne.packed)
    expect(step).not.toBeNull()
    close(step!, truth, 1e-9)
    expect(ne.count).toBe(200)
  })

  it('refuses a system with an unconstrained direction', () => {
    const ne = new NormalEquations()
    for (let i = 0; i < 10; i++) ne.add([1, i, 0, 0, 0, 0], 1, 1)
    expect(solveStep(ne.packed)).toBeNull()
  })

  it('solves a symmetric positive-definite system', () => {
    const a = Float64Array.from([4, 2, 2, 3])
    const x = choleskySolve(a, Float64Array.from([2, 1]), 2)!
    close(x, [0.5, 0], 1e-12)
  })

  it('finds the smallest eigenvalue', () => {
    // Eigenvalues of [[2, 1], [1, 2]] are 1 and 3.
    expect(smallestEigenvalue(Float64Array.from([2, 1, 1, 2]), 2)).toBeCloseTo(1, 10)
    const ne = new NormalEquations()
    ne.add([1, 0, 0, 0, 0, 0], 0, 4)
    ne.add([0, 1, 0, 0, 0, 0], 0, 0.5)
    for (let i = 2; i < 6; i++) {
      const row = [0, 0, 0, 0, 0, 0]
      row[i] = 1
      ne.add(row, 0, 2)
    }
    expect(smallestEigenvalue(unpackHessian(ne.packed), 6)).toBeCloseTo(0.5, 10)
  })
})

describe('motion scaling and re-orthonormalising', () => {
  it('scales a motion along its own screw for pure rotations and translations', () => {
    const turn = expTwist([0, 0, 0, 0.1, -0.2, 0.05])
    const half = scaleMotion(turn, 0.5)
    // rotationAngle uses acos, which resolves no finer than about 1e-8 near zero.
    expect(poseDistance(multiply(half, half), turn).angle).toBeLessThan(1e-7)
    const shift = expTwist([0.1, 0.2, -0.3, 0, 0, 0])
    expect(Array.from(scaleMotion(shift, 0.5).slice(12, 15))).toEqual([0.05, 0.1, -0.15])
    expect(poseDistance(scaleMotion(turn, 0), identity()).angle).toBe(0)
  })

  it('halves the angle and translation of a general motion', () => {
    const m = expTwist([0.02, 0.01, -0.03, 0.04, 0.02, -0.01])
    const half = scaleMotion(m, 0.5)
    expect(rotationAngle(half)).toBeCloseTo(rotationAngle(m) / 2, 12)
    expect(Math.hypot(half[12], half[13], half[14])).toBeCloseTo(
      Math.hypot(m[12], m[13], m[14]) / 2,
      12,
    )
  })

  it('returns the nearest rotation for a slightly skewed matrix and keeps the translation', () => {
    const m = expTwist([0.4, -0.1, 0.9, 0.3, 0.2, -0.5])
    const skewed = Float64Array.from(m)
    skewed[0] += 1e-4
    skewed[5] -= 2e-4
    skewed[9] += 1e-4
    const r = orthonormalised(skewed)
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) {
        let dot = 0
        for (let i = 0; i < 3; i++) dot += r[a * 4 + i] * r[b * 4 + i]
        expect(dot).toBeCloseTo(a === b ? 1 : 0, 12)
      }
    }
    expect(poseDistance(r, m).angle).toBeLessThan(1e-3)
    expect(Array.from(r.slice(12, 15))).toEqual(Array.from(m.slice(12, 15)))
  })
})
