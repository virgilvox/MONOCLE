import { describe, expect, it } from 'vitest'
import { invertRigid, transformPoint, type Vec3 } from '../math/mat4'
import { extractSurfaceNets } from '../mesh/surfaceNets'
import {
  box,
  cylinderY,
  lookAt,
  plane,
  renderDepth,
  sphere,
  testCamera,
  turnedAboutY,
  union,
} from '../testing/scenes'
import { cubeAround } from '../volume/grid'
import { DEFAULT_INTEGRATE_OPTIONS, TsdfVolume } from '../volume/tsdfVolume'
import { cropToCylinder, turntablePose, type TurntableAxis } from './turntable'

const DEG = Math.PI / 180

describe('turntable scanning from motor angles', () => {
  const k = testCamera(320, 240)
  const centre: [number, number, number] = [0, 0.1, 0.8]
  // The object (turns with the platter) and the room (does not).
  const object = union(
    box([0.0, 0.05, 0.8], [0.035, 0.05, 0.025]),
    sphere(0.03, 0.065, 0.83, 0.035),
    cylinderY([0, 0.105, 0.8], 0.1, 0.005),
  )
  const room = union(plane([0, -1, 0], -0.2), plane([0, 0, -1], -1.4))
  const camera = lookAt([0, -0.25, 0.15], [0, 0.05, 0.8])
  const toCamera = invertRigid(camera)
  const axisInCamera = transformPoint(toCamera, [0, -1, 0]).map(
    (v, i) => v - toCamera[12 + i],
  ) as Vec3
  const turntable: TurntableAxis = {
    axis: axisInCamera,
    point: transformPoint(toCamera, centre),
    direction: 1,
  }

  function frameAt(degrees: number) {
    return renderDepth(union(room, turnedAboutY(object, centre, degrees * DEG)), k, camera)
  }

  it('places every view so the turned object lines up', () => {
    // The object frame is the camera frame at angle 0. A point on the object
    // seen at angle 0 must land on the same object point seen at 40 degrees.
    const atZero = frameAt(0)
    const at40 = frameAt(40)
    const pose40 = turntablePose(turntable, 40)
    // Pixel at the image centre at 40 degrees, mapped into the object frame,
    // should sit on the object as seen at angle 0.
    const u = 160
    const v = 120
    const z = at40.data[v * 320 + u]
    expect(z).toBeGreaterThan(0)
    const p: Vec3 = [((u - k.cx) * z) / k.fx, ((v - k.cy) * z) / k.fy, z]
    const inObject = transformPoint(pose40, p)
    const inWorld = transformPoint(camera, inObject)
    expect(Math.abs(object(...inWorld))).toBeLessThan(1e-4)
    expect(atZero.data.some((d) => d > 0)).toBe(true)
  })

  it('fuses a full turn into a mesh on the true surface, background left out', () => {
    const truncation = 0.008
    // The volume lives in the object frame (the camera frame at angle 0).
    const volume = new TsdfVolume(cubeAround(transformPoint(toCamera, [0, 0.04, 0.8]), 0.22, 110))
    const crop = { radius: 0.09, minHeight: 0.003, maxHeight: 0.2 }
    for (let deg = 0; deg < 360; deg += 15) {
      const depth = cropToCylinder(frameAt(deg), k, turntable, crop)
      volume.integrate(depth, k, turntablePose(turntable, deg), {
        ...DEFAULT_INTEGRATE_OPTIONS,
        truncation,
      })
    }
    const mesh = extractSurfaceNets(volume.grid, volume.tsdf, volume.weight, { minWeight: 0 })
    expect(mesh.positions.length).toBeGreaterThan(3000)
    // Every vertex, taken back to the world, sits on the object, not the room.
    let worst = 0
    let sum = 0
    const n = mesh.positions.length / 3
    for (let i = 0; i < n; i++) {
      const p: Vec3 = [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]]
      const d = Math.abs(object(...transformPoint(camera, p)))
      worst = Math.max(worst, d)
      sum += d
    }
    expect(sum / n).toBeLessThan(0.0006)
    expect(worst).toBeLessThan(0.004)
  }, 60_000)

  it('crops points outside the cylinder above the platter', () => {
    const cropped = cropToCylinder(frameAt(0), k, turntable, {
      radius: 0.09,
      minHeight: 0.003,
      maxHeight: 0.2,
    })
    const full = frameAt(0)
    const kept = cropped.data.filter((d) => d > 0).length
    expect(kept).toBeGreaterThan(500)
    expect(kept).toBeLessThan(full.data.filter((d) => d > 0).length / 2)
  })
})
