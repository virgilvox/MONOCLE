import { describe, expect, it } from 'vitest'
import { DEFAULT_DEPTH_INPUT } from '../camera/depthInput'
import type { DepthImage } from '../camera/depthImage'
import { orbitPose, renderDepth, TABLETOP_CENTRE, tabletopScene, testCamera } from '../testing'
import { cubeAround } from '../volume/grid'
import { DEFAULT_INTEGRATE_OPTIONS } from '../volume/tsdfVolume'
import { CpuFusion } from './cpuBackend'

const toRaw = (depth: DepthImage) => Uint16Array.from(depth.data, (z) => Math.round(z * 1000))
const input = { ...DEFAULT_DEPTH_INPUT, minDepth: 0.1 }

describe('CPU fusion engine', () => {
  // A rig of several sensors: one engine, each frame with its own intrinsics.
  it('fuses a frame with its own intrinsics as an engine built for them would', () => {
    const base = testCamera(64, 48)
    const other = { ...base, fx: base.fx * 1.05, cx: base.cx + 3 }
    const grid = cubeAround(TABLETOP_CENTRE, 0.4, 32)
    const make = (camera: typeof base) =>
      new CpuFusion({ grid, camera, depth: input, fuse: DEFAULT_INTEGRATE_OPTIONS })
    const pose = orbitPose(0.3)
    const raw = toRaw(renderDepth(tabletopScene(), other, pose))

    const shared = make(base)
    shared.integrate(raw, pose, undefined, other)
    const dedicated = make(other)
    dedicated.integrate(raw, pose)
    expect(shared.volume.tsdf).toEqual(dedicated.volume.tsdf)
    expect(shared.volume.weight).toEqual(dedicated.volume.weight)

    const wrong = make(base)
    wrong.integrate(raw, pose)
    expect(wrong.volume.tsdf).not.toEqual(dedicated.volume.tsdf)
  })

  it('refuses intrinsics of another size', () => {
    const base = testCamera(64, 48)
    const engine = new CpuFusion({
      grid: cubeAround(TABLETOP_CENTRE, 0.4, 8),
      camera: base,
      depth: input,
      fuse: DEFAULT_INTEGRATE_OPTIONS,
    })
    const raw = new Uint16Array(64 * 48)
    expect(() => engine.integrate(raw, orbitPose(0), undefined, testCamera(32, 24))).toThrow(
      /32x24.*64x48/,
    )
  })
})
