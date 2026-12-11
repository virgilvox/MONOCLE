import { describe, expect, it } from 'vitest'
import { DEFAULT_DEPTH_INPUT } from '../camera/depthInput'
import type { DepthImage } from '../camera/depthImage'
import { fromRawDepth } from '../camera/depthImage'
import { removeDepthEdges } from '../camera/preprocess'
import { cylinderGrid } from '../pose/turntable'
import { turntableRig } from '../testing/rigs'
import {
  orbitPose,
  renderDepth,
  tabletopScene,
  TABLETOP_CENTRE,
  testCamera,
} from '../testing/scenes'
import { cubeAround } from '../volume/grid'
import { DEFAULT_INTEGRATE_OPTIONS, TsdfVolume } from '../volume/tsdfVolume'
import { CpuFusion } from './cpuBackend'
import { FusionSession } from './fusionSession'

const toRaw = (depth: DepthImage) => Uint16Array.from(depth.data, (z) => Math.round(z * 1000))
const input = { ...DEFAULT_DEPTH_INPUT, minDepth: 0.1 }

describe('fusion session', () => {
  it('fuses a turntable scan from motor angles alone, onto the true object', async () => {
    const rig = turntableRig()
    const fuse = { ...DEFAULT_INTEGRATE_OPTIONS, truncation: 0.009 }
    const backend = new CpuFusion({
      grid: cylinderGrid(rig.axis, rig.crop, 0.003),
      camera: rig.k,
      depth: input,
      fuse,
    })
    const session = new FusionSession(backend, {
      kind: 'turntable',
      axis: rig.axis,
      crop: rig.crop,
    })
    for (let i = 0; i < 12; i++) {
      const outcome = session.addFrame({
        index: i,
        raw: toRaw(rig.frameAt(i * 30)),
        degrees: i * 30,
      })
      expect(outcome.fused).toBe(true)
    }
    expect(session.stats.fused).toBe(12)
    const mesh = await session.extractMesh()
    const n = mesh.positions.length / 3
    expect(n).toBeGreaterThan(1000)
    let sum = 0
    let worst = 0
    for (let i = 0; i < n; i++) {
      const d = rig.errorAt([
        mesh.positions[i * 3],
        mesh.positions[i * 3 + 1],
        mesh.positions[i * 3 + 2],
      ])
      sum += d
      worst = Math.max(worst, d)
    }
    // 3 mm voxels and 12 views: well under a voxel on average, and nothing
    // from the room (which would sit centimetres off the object).
    expect(sum / n).toBeLessThan(0.001)
    expect(worst).toBeLessThan(0.006)
  }, 60_000)

  it('fuses exactly what the CPU reference fuses for the same frames', () => {
    const k = testCamera()
    const grid = cubeAround(TABLETOP_CENTRE, 0.4, 48)
    const backend = new CpuFusion({
      grid,
      camera: k,
      depth: input,
      fuse: DEFAULT_INTEGRATE_OPTIONS,
    })
    const session = new FusionSession(backend, { kind: 'given' })
    const direct = new TsdfVolume(grid)
    for (let f = 0; f < 3; f++) {
      const pose = orbitPose(f * 0.4)
      const raw = toRaw(renderDepth(tabletopScene(), k, pose))
      session.addFrame({ index: f, raw, pose })
      const edges = input.edges ?? { jump: 0, slope: 0 }
      const depth = removeDepthEdges(
        fromRawDepth(raw, k.width, k.height, 1000, input.minDepth, input.maxDepth),
        edges.jump,
        edges.slope,
      )
      direct.integrate(depth, k, pose, DEFAULT_INTEGRATE_OPTIONS)
    }
    expect(backend.volume.tsdf).toEqual(direct.tsdf)
    expect(backend.volume.weight).toEqual(direct.weight)
  })

  it('skips frames it cannot place and says why', () => {
    const k = testCamera(32, 24)
    const raw = new Uint16Array(32 * 24).fill(800)
    const grid = cubeAround(TABLETOP_CENTRE, 0.4, 16)
    const fuse = DEFAULT_INTEGRATE_OPTIONS
    const given = new FusionSession(new CpuFusion({ grid, camera: k, depth: input, fuse }), {
      kind: 'given',
    })
    expect(given.addFrame({ index: 0, raw })).toMatchObject({ fused: false, skipped: 'no pose' })
    expect(given.addFrame({ index: 1, raw, pose: orbitPose(0) }).fused).toBe(true)
    expect(given.addFrame({ index: 1, raw, pose: orbitPose(0) })).toMatchObject({
      fused: false,
      skipped: 'stale',
    })
    expect(given.lastPose).toEqual(orbitPose(0))
    expect(given.stats).toEqual({
      received: 3,
      fused: 1,
      skipped: { 'no pose': 1, 'no angle': 0, stale: 1 },
    })

    const rig = turntableRig(k)
    const turning = new FusionSession(new CpuFusion({ grid, camera: k, depth: input, fuse }), {
      kind: 'turntable',
      axis: rig.axis,
      crop: rig.crop,
    })
    expect(turning.addFrame({ index: 0, raw, pose: orbitPose(0) })).toMatchObject({
      skipped: 'no angle',
    })
    expect(turning.addFrame({ index: 1, raw, degrees: Number.NaN }).skipped).toBe('no angle')
    expect(turning.addFrame({ index: 2, raw, degrees: 30 }).fused).toBe(true)

    turning.reset()
    expect(turning.stats.received).toBe(0)
    expect(turning.lastPose).toBeNull()
    expect(turning.addFrame({ index: 0, raw, degrees: 0 }).fused).toBe(true)
  })
})
