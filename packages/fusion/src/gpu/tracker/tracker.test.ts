/**
 * Layout checks for the tracker's uniforms and state: the WGSL structs and
 * the packers must agree byte for byte, or the kernels read garbage. The
 * kernels themselves run in the GPU self-test (apps/desktop/scripts/gpu-parity.mjs).
 */

import { describe, expect, it } from 'vitest'
import { atLevel } from '../../camera/intrinsics'
import { expTwist } from '../../math/se3'
import { DEFAULT_TRACK_GATE } from '../../track/outcome'
import { testCamera } from '../../testing/scenes'
import { GATE_STRUCT, LEVEL_STRUCT, PHOTO_STRUCT, TRACK_STATE_STRUCT } from '../wgsl/trackCommon'
import { IMAGE_STRUCT } from '../wgsl/trackImage'
import { DEFAULT_GPU_TRACK_OPTIONS } from './options'
import {
  GATE_BYTES,
  IMAGE_LEVEL_BYTES,
  LEVEL_BYTES,
  meanBrightness,
  packImageLevel,
  packPhoto,
  PHOTO_BYTES,
  packGate,
  packLevel,
  packStateHead,
  readState,
  STATE_BYTES,
  STATE_HEAD_BYTES,
} from './uniforms'

/** `name: type` pairs of a WGSL struct, one or more per line. */
function fields(struct: string): { name: string; type: string }[] {
  const body = struct.slice(struct.indexOf('{') + 1, struct.lastIndexOf('}'))
  const out: { name: string; type: string }[] = []
  const re = /(\w+)\s*:\s*((?:array<[^>]+>)|(?:mat4x4<f32>)|(?:vec3<f32>)|\w+)/g
  for (const m of body.matchAll(re)) out.push({ name: m[1], type: m[2] })
  return out
}

/** WGSL storage-layout byte offsets for the types these structs use. */
function offsets(struct: string): Map<string, number> {
  const at = new Map<string, number>()
  let offset = 0
  for (const { name, type } of fields(struct)) {
    let align = 4
    let size = 4
    if (type === 'mat4x4<f32>') [align, size] = [16, 64]
    else if (type === 'vec3<f32>') [align, size] = [16, 12]
    else if (type.startsWith('array<')) size = 4 * Number(type.match(/,\s*(\d+)>/)![1])
    offset = Math.ceil(offset / align) * align
    at.set(name, offset)
    offset += size
  }
  at.set('$size', Math.ceil(offset / 16) * 16)
  return at
}

describe('tracker uniform layouts', () => {
  it('packs a level in the order the struct declares it', () => {
    const names = fields(LEVEL_STRUCT).map((f) => f.name)
    expect(names.length * 4).toBe(LEVEL_BYTES)
    const k = atLevel(testCamera(640, 480), 1)
    const level = DEFAULT_GPU_TRACK_OPTIONS.levels[0]
    const buffer = packLevel(
      { k, level, truncation: 0.04, voxelSize: 0.008, groups: 300, mode: 1 },
      DEFAULT_GPU_TRACK_OPTIONS,
    )
    expect(buffer.byteLength).toBe(LEVEL_BYTES)
    const f = new Float32Array(buffer)
    const u = new Uint32Array(buffer)
    const at = (name: string) => names.indexOf(name)
    expect(f[at('fx')]).toBeCloseTo(k.fx, 4)
    expect(u[at('width')]).toBe(320)
    expect(u[at('minCount')]).toBe(level.minResiduals)
    expect(f[at('band')]).toBeCloseTo(0.04 * DEFAULT_GPU_TRACK_OPTIONS.bandLimit, 6)
    expect(f[at('sigmaFloor')]).toBeCloseTo(DEFAULT_GPU_TRACK_OPTIONS.sigmaFloor, 6)
    expect(f[at('priorTranslation')]).toBeCloseTo(1 / 0.02 ** 2, 2)
    expect(f[at('priorRotation')]).toBeCloseTo(1 / 0.035 ** 2, 2)
    expect(u[at('groups')]).toBe(300)
    expect(u[at('mode')]).toBe(1)
    expect(f[at('saturation')]).toBeCloseTo(DEFAULT_GPU_TRACK_OPTIONS.saturation, 6)
  })

  it('raises the noise floor to a share of the voxel when asked', () => {
    const names = fields(LEVEL_STRUCT).map((f) => f.name)
    const k = testCamera(320, 240)
    const level = DEFAULT_GPU_TRACK_OPTIONS.levels[0]
    const setup = { k, level, truncation: 0.08, voxelSize: 0.02, groups: 1, mode: 0 as const }
    const floor = (voxels: number) =>
      new Float32Array(
        packLevel(setup, { ...DEFAULT_GPU_TRACK_OPTIONS, sigmaFloorVoxels: voxels }),
      )[names.indexOf('sigmaFloor')]
    expect(floor(0)).toBeCloseTo(0.002, 6)
    expect(floor(0.5)).toBeCloseTo(0.01, 6)
  })

  it('packs the gate with distances scaled by the truncation', () => {
    const names = fields(GATE_STRUCT).map((f) => f.name)
    expect(names.length * 4).toBe(GATE_BYTES)
    const f = new Float32Array(packGate(DEFAULT_TRACK_GATE, 0.05))
    const u = new Uint32Array(packGate(DEFAULT_TRACK_GATE, 0.05))
    expect(f[names.indexOf('goodRms')]).toBeCloseTo(DEFAULT_TRACK_GATE.goodRms * 0.05, 6)
    expect(f[names.indexOf('maxJump')]).toBeCloseTo(DEFAULT_TRACK_GATE.maxJump, 6)
    expect(u[names.indexOf('minCount')]).toBe(DEFAULT_TRACK_GATE.minResiduals)
  })

  it('reads and writes the state at the offsets WGSL lays it out at', () => {
    const at = offsets(TRACK_STATE_STRUCT)
    expect(at.get('$size')).toBe(STATE_BYTES)
    expect(at.get('eig')).toBe(STATE_HEAD_BYTES)
    const expected: Record<string, number> = {
      pose: 0,
      best: 16,
      initial: 32,
      centre: 48,
      bestCost: 51,
      lambda: 52,
      hasBest: 53,
      converged: 54,
      iterations: 55,
      status: 56,
      fuse: 57,
      allowFuse: 58,
      eig: 60,
      bestSums: 68,
      finalSums: 100,
      metrics: 132,
    }
    for (const [name, float] of Object.entries(expected)) expect(at.get(name)).toBe(float * 4)
  })

  it('starts every pose at the initial guess, centred on its camera', () => {
    const initial = expTwist([0.3, -0.1, 1.2, 0.1, 0.2, -0.3])
    const f = new Float32Array(packStateHead(initial, true))
    const u = new Uint32Array(f.buffer)
    for (const base of [0, 16, 32]) {
      for (let i = 0; i < 16; i++) expect(f[base + i]).toBeCloseTo(initial[i], 6)
    }
    expect([f[48], f[49], f[50]].map((x) => +x.toFixed(5))).toEqual(
      [initial[12], initial[13], initial[14]].map((x) => +x.toFixed(5)),
    )
    expect(f[51]).toBeGreaterThan(1e37)
    expect(u[58]).toBe(1)
  })

  it('reads an outcome back from the state', () => {
    const buffer = new ArrayBuffer(STATE_BYTES)
    const f = new Float32Array(buffer)
    const u = new Uint32Array(buffer)
    f.set(expTwist([0.1, 0.2, 0.3, 0.01, 0.02, 0.03]), 0)
    u[55] = 17
    u[56] = 1
    u[57] = 0
    f.set([0.6, 0.02, 0.003, 0.01, 0.02, 900, 4000, 6000], 132)
    f.set([1, 2, 3, 4, 5, 6], 60)
    const o = readState(buffer)
    expect(o.status).toBe('poor')
    expect(o.fused).toBe(false)
    expect(o.iterations).toBe(17)
    expect(o.inlierShare).toBeCloseTo(0.6, 6)
    expect(o.conditioning).toBeCloseTo(900, 3)
    expect(o.residuals).toBe(4000)
    expect(o.depthPixels).toBe(6000)
    expect(o.eigenvalues).toEqual([1, 2, 3, 4, 5, 6])
    expect(o.pose[13]).toBeCloseTo(f[13], 6)
  })

  it('packs the colour term after the reference camera, off without a reference', () => {
    const at = offsets(PHOTO_STRUCT)
    expect(at.get('$size')).toBe(PHOTO_BYTES)
    const colour = DEFAULT_GPU_TRACK_OPTIONS.colour
    const fromWorld = expTwist([0.1, -0.3, 0.2, 0.05, -0.1, 0.2])
    const on = packPhoto({ fromWorld, gain: 1.1 }, { ...colour, weight: 0.3 })
    const f = new Float32Array(on)
    const u = new Uint32Array(on)
    const word = (name: string) => at.get(name)! / 4
    for (let i = 0; i < 16; i++) expect(f[word('refFromWorld') + i]).toBeCloseTo(fromWorld[i], 6)
    expect(f[word('sigma')]).toBeCloseTo(colour.sigma, 6)
    expect(f[word('weight')]).toBeCloseTo(0.3, 6)
    expect(u[word('enabled')]).toBe(1)
    expect(f[word('gain')]).toBeCloseTo(1.1, 6)
    expect(f[word('depthBase')]).toBeCloseTo(colour.occlusion.base, 6)
    expect(f[word('depthSlope')]).toBeCloseTo(colour.occlusion.slope, 6)
    expect(new Uint32Array(packPhoto(null, colour))[word('enabled')]).toBe(0)
    expect(
      new Uint32Array(packPhoto({ fromWorld, gain: 1 }, { ...colour, weight: 0 }))[word('enabled')],
    ).toBe(0)
  })

  it('packs an image level with the source size and the block factor', () => {
    const names = fields(IMAGE_STRUCT).map((f) => f.name)
    expect(names.length * 4).toBe(IMAGE_LEVEL_BYTES)
    const u = new Uint32Array(
      packImageLevel({ width: 640, height: 480 }, 4, { width: 160, height: 120 }),
    )
    const at = (name: string) => u[names.indexOf(name)]
    expect([at('srcWidth'), at('srcHeight'), at('factor'), at('width'), at('height')]).toEqual([
      640, 480, 4, 160, 120,
    ])
  })

  it('measures mean brightness on a 0 to 1 scale', () => {
    const rgba = new Uint8Array(64 * 48 * 4)
    for (let i = 0; i < rgba.length; i += 4) rgba.set([255, 255, 255, 255], i)
    expect(meanBrightness(rgba, 64, 48)).toBeCloseTo(1, 6)
    rgba.fill(0)
    expect(meanBrightness(rgba, 64, 48)).toBe(0)
    // Pure green weighs 0.587, as in Rec. 601 luma.
    for (let i = 0; i < rgba.length; i += 4) rgba[i + 1] = 255
    expect(meanBrightness(rgba, 64, 48)).toBeCloseTo(0.587, 6)
  })
})
