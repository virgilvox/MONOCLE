import { describe, expect, it } from 'vitest'
import { transformPoint, type Vec3 } from '../math/mat4'
import { extractSurfaceNets } from '../mesh/surfaceNets'
import { turntableRig } from '../testing/rigs'
import { voxelCount } from '../volume/grid'
import { DEFAULT_INTEGRATE_OPTIONS, TsdfVolume } from '../volume/tsdfVolume'
import { cropToCylinder, cylinderGrid, turntablePose } from './turntable'

describe('turntable scanning from motor angles', () => {
  const rig = turntableRig()
  const { k, axis, crop } = rig

  it('places every view so the turned object lines up', () => {
    // The pixel at the image centre at 40 degrees, taken into the object
    // frame, must sit on the object as it stood at angle 0.
    const at40 = rig.frameAt(40)
    const u = 160
    const v = 120
    const z = at40.data[v * 320 + u]
    expect(z).toBeGreaterThan(0)
    const p: Vec3 = [((u - k.cx) * z) / k.fx, ((v - k.cy) * z) / k.fy, z]
    expect(rig.errorAt(transformPoint(turntablePose(axis, 40), p))).toBeLessThan(1e-4)
  })

  it('fuses a full turn into a mesh on the true surface, background left out', () => {
    const truncation = 0.008
    // The volume lives in the object frame (the camera frame at angle 0).
    const volume = new TsdfVolume(cylinderGrid(axis, crop, 0.002))
    for (let deg = 0; deg < 360; deg += 15) {
      const depth = cropToCylinder(rig.frameAt(deg), k, axis, crop)
      volume.integrate(depth, k, turntablePose(axis, deg), {
        ...DEFAULT_INTEGRATE_OPTIONS,
        truncation,
      })
    }
    const mesh = extractSurfaceNets(volume.grid, volume.tsdf, volume.weight, { minWeight: 0 })
    expect(mesh.positions.length).toBeGreaterThan(3000)
    let worst = 0
    let sum = 0
    const n = mesh.positions.length / 3
    for (let i = 0; i < n; i++) {
      const d = rig.errorAt([
        mesh.positions[i * 3],
        mesh.positions[i * 3 + 1],
        mesh.positions[i * 3 + 2],
      ])
      worst = Math.max(worst, d)
      sum += d
    }
    expect(sum / n).toBeLessThan(0.0006)
    expect(worst).toBeLessThan(0.004)
  }, 60_000)

  it('crops points outside the cylinder above the platter', () => {
    const full = rig.frameAt(0)
    const cropped = cropToCylinder(full, k, axis, crop)
    const kept = cropped.data.filter((d) => d > 0).length
    expect(kept).toBeGreaterThan(500)
    expect(kept).toBeLessThan(full.data.filter((d) => d > 0).length / 2)
  })

  it('sizes a grid that holds the whole cylinder and little else', () => {
    const grid = cylinderGrid(axis, crop, 0.002)
    const hi = grid.dims.map((d, a) => grid.origin[a] + d * grid.voxelSize)
    // Points round the rims of the cylinder's two ends, in the volume frame.
    const [ax, ay, az] = axis.axis
    const side = Math.abs(ax) < 0.9 ? [1, 0, 0] : [0, 1, 0]
    const e1 = normalize(cross(axis.axis, side as Vec3))
    const e2 = cross(axis.axis, e1)
    for (const h of [crop.minHeight, crop.maxHeight]) {
      for (let t = 0; t < 2 * Math.PI; t += Math.PI / 8) {
        for (let a = 0; a < 3; a++) {
          const p =
            axis.point[a] +
            [ax, ay, az][a] * h +
            crop.radius * (Math.cos(t) * e1[a] + Math.sin(t) * e2[a])
          expect(p).toBeGreaterThanOrEqual(grid.origin[a])
          expect(p).toBeLessThanOrEqual(hi[a])
        }
      }
    }
    // The volume is axis-aligned in the object frame and the axis is tilted
    // there (the camera looks down), so the box holds about 2.3 times the
    // cylinder; 3 times would mean the bounds are loose.
    const cylinderVolume = Math.PI * crop.radius ** 2 * (crop.maxHeight - crop.minHeight)
    expect(voxelCount(grid) * grid.voxelSize ** 3).toBeLessThan(cylinderVolume * 3)
  })
})

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function normalize(a: Vec3): Vec3 {
  const n = Math.hypot(...a)
  return [a[0] / n, a[1] / n, a[2] / n]
}
