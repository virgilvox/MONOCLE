import { describe, expect, it } from 'vitest'
import { invertRigid, transformPoint, type Vec3 } from '../math/mat4'
import {
  box,
  cylinderY,
  lookAt,
  plane,
  renderDepth,
  testCamera,
  turnedAboutY,
  union,
} from '../testing/scenes'
import { axisFromPlanes, CalibrationError } from './axisFromPlanes'
import { boardFoot, calibrateFromSweep } from './boardSweep'
import { fitPlane, ransacPlane, seededRandom } from './planes'

const DEG = Math.PI / 180

function rotateAbout(axis: Vec3, v: Vec3, angle: number): Vec3 {
  // Rodrigues.
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const d = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2]
  const x: Vec3 = [
    axis[1] * v[2] - axis[2] * v[1],
    axis[2] * v[0] - axis[0] * v[2],
    axis[0] * v[1] - axis[1] * v[0],
  ]
  return [0, 1, 2].map((i) => v[i] * c + x[i] * s + axis[i] * d * (1 - c)) as Vec3
}

describe('plane fitting', () => {
  it('fits a plane through noisy points and faces the camera', () => {
    const random = seededRandom(3)
    const pts: number[] = []
    for (let i = 0; i < 500; i++) {
      const x = random() - 0.5
      const y = random() - 0.5
      pts.push(x, y, 1 + 0.2 * x + 0.001 * (random() - 0.5))
    }
    const plane = fitPlane(pts)
    expect(plane.offset).toBeLessThan(0)
    expect(plane.normal[2]).toBeLessThan(0)
    expect(Math.abs(plane.normal[0] / plane.normal[2] + 0.2)).toBeLessThan(0.01)
    expect(plane.rms).toBeLessThan(0.001)
  })

  it('finds the dominant plane among outliers', () => {
    const random = seededRandom(5)
    const pts: number[] = []
    for (let i = 0; i < 400; i++) pts.push(random(), random(), 2)
    for (let i = 0; i < 200; i++) pts.push(random(), random(), random() * 3)
    const found = ransacPlane(Float64Array.from(pts), { threshold: 0.002, iterations: 100, random })
    expect(found).not.toBeNull()
    expect(found!.inliers.length).toBeGreaterThanOrEqual(400)
    expect(Math.abs(found!.plane.offset + 2)).toBeLessThan(1e-6)
  })
})

describe('axis from planes', () => {
  const axis: Vec3 = [0.1, -0.95, -0.29].map((v, _, a) => v / Math.hypot(...a)) as Vec3
  const point: Vec3 = [0.02, 0.1, 0.7]
  const n0: Vec3 = (() => {
    // A board normal perpendicular to the axis, roughly facing the camera.
    const raw: Vec3 = [0, 0, -1]
    const d = raw[0] * axis[0] + raw[1] * axis[1] + raw[2] * axis[2]
    const p: Vec3 = [raw[0] - d * axis[0], raw[1] - d * axis[1], raw[2] - d * axis[2]]
    const l = Math.hypot(...p)
    return [p[0] / l, p[1] / l, p[2] / l]
  })()
  const offset = 0.012

  function planesAt(degrees: number[], direction: 1 | -1, noise = 0) {
    const random = seededRandom(11)
    return degrees.map((deg) => {
      const normal = rotateAbout(axis, n0, direction * deg * DEG)
      const d = normal[0] * point[0] + normal[1] * point[1] + normal[2] * point[2] - offset
      return { degrees: deg, plane: { normal, offset: d + noise * (random() - 0.5) } }
    })
  }

  it('recovers the axis, its direction and the board offset', () => {
    const result = axisFromPlanes(planesAt([-60, -30, 0, 30, 60], 1), [0, -1, 0], point)
    for (let a = 0; a < 3; a++) {
      expect(result.axis[a]).toBeCloseTo(axis[a], 9)
      expect(result.point[a]).toBeCloseTo(point[a], 9)
    }
    expect(result.direction).toBe(1)
    expect(result.angleScale).toBeCloseTo(1, 6)
    expect(result.boardOffset).toBeCloseTo(offset, 9)
  })

  it('tells a reversed motor from a forward one', () => {
    expect(axisFromPlanes(planesAt([0, 20, 40, 60], -1), [0, -1, 0], point).direction).toBe(-1)
  })

  it('reports a wrong steps-per-degree setting as an angle scale', () => {
    const planes = planesAt([0, 30, 60, 90], 1).map((p, i) => ({
      ...p,
      degrees: [0, 15, 30, 45][i],
    }))
    expect(axisFromPlanes(planes, [0, -1, 0], point).angleScale).toBeCloseTo(2, 6)
  })

  it('refuses too few or too close angles', () => {
    expect(() => axisFromPlanes(planesAt([0, 30], 1), [0, -1, 0], point)).toThrow(CalibrationError)
    expect(() => axisFromPlanes(planesAt([0, 5, 10], 1), [0, -1, 0], point)).toThrow(
      CalibrationError,
    )
  })
})

describe('calibration from a rendered board sweep', () => {
  /** Sweep a board on a platter and check the solved axis against the truth. */
  function sweepAndCheck(below: 'nothing' | 'table') {
    const k = testCamera(320, 240)
    // A platter 10 cm in radius whose top is the plane y = 0.1 (up is -y),
    // with a 16 x 12 cm board standing on it 1 cm off the axis.
    const centre: [number, number, number] = [0, 0.1, 0.8]
    const platter = cylinderY([0, 0.105, 0.8], 0.1, 0.005)
    const board = box([0.01, 0.04, 0.8], [0.08, 0.06, 0.002])
    // The table the scanner stands on, 3 cm below the platter top: near
    // enough that the board's plane meets it within the search radius.
    const parts = below === 'table' ? [platter, plane([0, -1, 0], -0.13)] : [platter]
    const camera = lookAt([0, -0.25, 0.15], [0, 0.04, 0.8])
    const degrees = [-60, -45, -30, -15, 0, 15, 30, 45, 60]
    const frames = degrees.map((deg) => ({
      degrees: deg,
      depth: renderDepth(union(...parts, turnedAboutY(board, centre, deg * DEG)), k, camera),
    }))
    const { calibration, used } = calibrateFromSweep(frames, k)
    // The table can hide the board's lower edge at a steep angle; the app
    // needs five views.
    expect(used).toBeGreaterThanOrEqual(below === 'table' ? degrees.length - 1 : degrees.length)

    const toCamera = invertRigid(camera)
    const trueAxis = transformPoint(toCamera, [0, -1, 0]).map(
      (v, i) => v - toCamera[12 + i],
    ) as Vec3
    const truePoint = transformPoint(toCamera, centre)
    const dotAxis = calibration.axis.reduce((s, v, i) => s + v * trueAxis[i], 0)
    expect(Math.acos(Math.min(1, dotAxis)) / DEG).toBeLessThan(0.5)
    // The point may slide along the axis by the foot estimate; compare across it.
    const diff = calibration.point.map((v, i) => v - truePoint[i]) as Vec3
    const along = diff.reduce((s, v, i) => s + v * trueAxis[i], 0)
    const across = Math.hypot(...diff.map((v, i) => v - along * trueAxis[i]))
    expect(across).toBeLessThan(0.0015)
    expect(Math.abs(along)).toBeLessThan(0.004)
    expect(calibration.direction).toBe(1)
    expect(Math.abs(calibration.angleScale - 1)).toBeLessThan(0.02)
  }

  // Rendering and fitting a sweep takes about 3 s here and more on a CI
  // runner, past vitest's 5 s default.
  const SWEEP_TIMEOUT_MS = 30_000

  it('finds the axis from depth alone', () => sweepAndCheck('nothing'), SWEEP_TIMEOUT_MS)

  // The board's plane runs on below the platter and meets the table past its
  // edge; the axis point must stay on the platter top, where the scan's crop
  // is measured from.
  it(
    'keeps the axis point on the platter with a table below it',
    () => sweepAndCheck('table'),
    SWEEP_TIMEOUT_MS,
  )
})

describe("the board's foot", () => {
  const up: Vec3 = [0, -1, 0]
  /** Points on an upright board from height `from` to `to` (up is -y). */
  const column = (from: number, to: number, step = 0.001): Vec3[] =>
    Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => [
      0,
      -(from + i * step),
      0.8,
    ])

  it('is the bottom of the board', () => {
    const foot = boardFoot(column(0, 0.12), up, 0.01)
    expect(-foot[1]).toBeLessThan(0.004)
  })

  it("leaves out where the board's plane meets the table below a gap", () => {
    // The table 6 cm down, met along a line of 40 points past the platter's edge.
    const table = column(-0.062, -0.058, 0.0001)
    const foot = boardFoot([...column(0, 0.12), ...table], up, 0.01)
    expect(Math.abs(-foot[1])).toBeLessThan(0.004)
  })
})
