/**
 * Node-side checks for the GPU engine: the uniform layouts the WGSL structs
 * read, half-float decoding, and the comparison maths of the self-test. The
 * kernels themselves run in apps/desktop/scripts/gpu-parity.mjs, which needs
 * a GPU.
 */

import { describe, expect, it } from 'vitest'
import { DEFAULT_DEPTH_INPUT } from '../camera/depthInput'
import { testCamera } from '../testing/scenes'
import { identity, invertRigid } from '../math/mat4'
import { expTwist } from '../math/se3'
import { cubeAround } from '../volume/grid'
import { DEFAULT_INTEGRATE_OPTIONS } from '../volume/tsdfVolume'
import { halfToFloat } from './gpuFusion'
import {
  areaAndNormal,
  compareImages,
  compareVolumes,
  indicesInRange,
  nearestDistances,
  stats,
  vertexColourError,
} from './selfTest/compare'
import {
  CAMERA_BYTES,
  FRAME_BYTES,
  GRID_BYTES,
  MESH_BYTES,
  packCamera,
  packFrame,
  packGrid,
  packMesh,
} from './uniforms'
import { CAMERA_STRUCT, FRAME_STRUCT, GRID_STRUCT, MESH_STRUCT } from './wgsl/common'
import { CONFIDENCE_WGSL, CONVERT_WGSL, EDGES_WGSL } from './wgsl/frame'
import { CLEAR_VOLUME_WGSL, INTEGRATE_WGSL } from './wgsl/integrate'
import { RAYCAST_WGSL } from './wgsl/raycast'
import { SURFACE_CELLS_WGSL, SURFACE_QUADS_WGSL } from './wgsl/surfaceNets'

/** Field names of a WGSL struct in declaration order. */
function fields(struct: string): string[] {
  const body = struct.slice(struct.indexOf('{') + 1, struct.lastIndexOf('}'))
  return body
    .split(',')
    .map((part) => part.trim().split(':')[0].trim())
    .filter(Boolean)
}

describe('uniform layouts', () => {
  it('packs the camera as two matrices then fx fy cx cy width height', () => {
    const k = testCamera(320, 240)
    const pose = expTwist([0.1, -0.2, 0.3, 0.05, 0.1, -0.02])
    const buffer = packCamera(k, pose)
    expect(buffer.byteLength).toBe(CAMERA_BYTES)
    const f = new Float32Array(buffer)
    const u = new Uint32Array(buffer)
    const inverse = invertRigid(pose)
    for (let i = 0; i < 16; i++) {
      expect(f[i]).toBeCloseTo(inverse[i], 6)
      expect(f[16 + i]).toBeCloseTo(pose[i], 6)
    }
    expect([f[32], f[33], f[34], f[35]]).toEqual([
      Math.fround(k.fx),
      Math.fround(k.fy),
      Math.fround(k.cx),
      Math.fround(k.cy),
    ])
    expect([u[36], u[37]]).toEqual([320, 240])
    expect(fields(CAMERA_STRUCT)).toEqual([
      'camFromWorld',
      'worldFromCam',
      'fx',
      'fy',
      'cx',
      'cy',
      'width',
      'height',
      'skip',
      'hasColour',
    ])
    expect(new Uint32Array(packCamera(k, pose))[39]).toBe(0)
    expect(new Uint32Array(packCamera(k, pose, true))[39]).toBe(1)
  })

  it('writes the identity pose as the identity twice', () => {
    const f = new Float32Array(packCamera(testCamera(), identity()))
    const id = Array.from(identity())
    // The inverse carries -0 translations; + 0 folds them to 0.
    expect(Array.from(f.slice(0, 16), (x) => x + 0)).toEqual(id)
    expect(Array.from(f.slice(16, 32))).toEqual(id)
  })

  it('packs the grid origin and voxel size, then the dims at byte 16', () => {
    const grid = cubeAround([0.1, 0.2, 0.8], 0.4, 96)
    const buffer = packGrid(grid)
    expect(buffer.byteLength).toBe(GRID_BYTES)
    const f = new Float32Array(buffer)
    const u = new Uint32Array(buffer)
    expect(f[0]).toBeCloseTo(-0.1, 6)
    expect(f[3]).toBeCloseTo(0.4 / 96, 9)
    expect([u[4], u[5], u[6]]).toEqual([96, 96, 96])
    expect(fields(GRID_STRUCT)).toEqual(['origin', 'voxel', 'dims', 'pad'])
  })

  it('packs the frame parameters in the order the struct declares them', () => {
    const buffer = packFrame(DEFAULT_DEPTH_INPUT, DEFAULT_INTEGRATE_OPTIONS)
    expect(buffer.byteLength).toBe(FRAME_BYTES)
    const names = fields(FRAME_STRUCT)
    // Sixteen 4-byte scalars: the WGSL size equals the packed size.
    expect(names.length * 4).toBe(FRAME_BYTES)
    const f = new Float32Array(buffer)
    const u = new Uint32Array(buffer)
    const at = (name: string) => names.indexOf(name)
    expect(f[at('depthScale')]).toBeCloseTo(0.001, 9)
    expect(f[at('truncation')]).toBeCloseTo(DEFAULT_INTEGRATE_OPTIONS.truncation, 9)
    expect(f[at('maxWeight')]).toBe(DEFAULT_INTEGRATE_OPTIONS.maxWeight)
    expect(u[at('removeEdges')]).toBe(1)
    expect(u[at('behindDecay')]).toBe(1)
    expect(u[at('noiseWeighted')]).toBe(1)
    expect(u[at('bilinear')]).toBe(1)
    expect(f[at('refSigma')]).toBeGreaterThan(0.001)
  })

  it('turns edge removal and the weight model off when asked', () => {
    const buffer = packFrame(
      { ...DEFAULT_DEPTH_INPUT, edges: null },
      {
        ...DEFAULT_INTEGRATE_OPTIONS,
        depthLookup: 'nearest',
        weightModel: {
          ...DEFAULT_INTEGRATE_OPTIONS.weightModel,
          kind: 'constant',
          noiseWeighted: false,
        },
      },
    )
    const names = fields(FRAME_STRUCT)
    const u = new Uint32Array(buffer)
    for (const flag of ['removeEdges', 'behindDecay', 'noiseWeighted', 'bilinear']) {
      expect(u[names.indexOf(flag)]).toBe(0)
    }
  })

  it('packs the mesh crop box at bytes 16 and 32', () => {
    const buffer = packMesh(0.5, { min: [-1, -2, -3], max: [1, 2, 3] }, 100, 200)
    expect(buffer.byteLength).toBe(MESH_BYTES)
    const f = new Float32Array(buffer)
    const u = new Uint32Array(buffer)
    expect(f[0]).toBe(0.5)
    expect([u[1], u[2], u[3]]).toEqual([1, 100, 200])
    expect([f[4], f[5], f[6]]).toEqual([-1, -2, -3])
    expect([f[8], f[9], f[10]]).toEqual([1, 2, 3])
    expect(fields(MESH_STRUCT)).toEqual([
      'minWeight',
      'crop',
      'maxVertices',
      'maxTriangles',
      'cropMin',
      'pad0',
      'cropMax',
      'pad1',
    ])
    expect(new Uint32Array(packMesh(0, undefined, 1, 1))[1]).toBe(0)
  })
})

describe('kernel sources', () => {
  const modules = {
    CONVERT_WGSL,
    EDGES_WGSL,
    CONFIDENCE_WGSL,
    INTEGRATE_WGSL,
    CLEAR_VOLUME_WGSL,
    RAYCAST_WGSL,
    SURFACE_CELLS_WGSL,
    SURFACE_QUADS_WGSL,
  }

  it('each declares one main entry point and bindings 0..n with no gaps', () => {
    for (const [name, code] of Object.entries(modules)) {
      expect(code.match(/fn main\(/g), name).toHaveLength(1)
      const bindings = [...code.matchAll(/@binding\((\d+)\)/g)].map((m) => Number(m[1]))
      expect(bindings, name).toEqual(bindings.map((_, i) => i))
    }
  })

  it('integrates one voxel per invocation over a 3D dispatch', () => {
    // US 8,587,583 claims a thread per voxel column sweeping the volume; keep it per voxel.
    expect(INTEGRATE_WGSL).toContain('@workgroup_size(4, 4, 4)')
    expect(INTEGRATE_WGSL).not.toMatch(/for \(var \w+ = 0u; \w+ < grid\.dims/)
  })
})

describe('halfToFloat', () => {
  it('decodes normal, subnormal, zero, infinite and NaN halves', () => {
    expect(halfToFloat(0x3c00)).toBe(1)
    expect(halfToFloat(0xbc00)).toBe(-1)
    expect(halfToFloat(0x3800)).toBe(0.5)
    expect(halfToFloat(0x5400)).toBe(64)
    expect(halfToFloat(0x0000)).toBe(0)
    expect(halfToFloat(0x0001)).toBeCloseTo(5.960464477539063e-8, 20)
    expect(halfToFloat(0x7c00)).toBe(Infinity)
    expect(halfToFloat(0xfc00)).toBe(-Infinity)
    expect(halfToFloat(0x7e00)).toBeNaN()
    expect(halfToFloat(0x3bff)).toBeCloseTo(0.99951171875, 12)
  })
})

describe('self-test comparisons', () => {
  it('summarises values by mean, 99th percentile and max', () => {
    const s = stats(Array.from({ length: 100 }, (_, i) => i + 1))
    expect(s).toEqual({ count: 100, mean: 50.5, p99: 100, max: 100 })
    expect(stats([])).toEqual({ count: 0, mean: 0, p99: 0, max: 0 })
  })

  it('compares volumes on voxels both observed and counts one-sided ones', () => {
    const a = { tsdf: Float32Array.of(0.5, 0.2, 1, -0.4), weight: Float32Array.of(2, 1, 0, 4) }
    const b = { tsdf: Float32Array.of(0.5, 0.25, 0.3, -0.4), weight: Float32Array.of(2, 1, 1, 2) }
    const c = compareVolumes(a, b)
    expect(c.observedMismatch).toBeCloseTo(1 / 4, 12)
    expect(c.tsdf.count).toBe(3)
    expect(c.tsdf.max).toBeCloseTo(0.05, 6)
    expect(c.weightRelative.max).toBeCloseTo(0.5, 12)
  })

  it('measures vertex colours against the truth, channel by channel', () => {
    const mesh = {
      positions: Float32Array.of(0, 0, 0, 1, 0, 0),
      indices: new Uint32Array(0),
      colors: Uint8Array.of(10, 20, 30, 200, 200, 200),
    }
    const e = vertexColourError(mesh, (x) => (x === 0 ? [10, 25, 30] : [190, 200, 230]))
    expect(e.count).toBe(2)
    expect(e.max).toBe(30)
    expect(e.mean).toBe(17.5)
    expect(vertexColourError({ ...mesh, colors: undefined }, () => [0, 0, 0]).count).toBe(0)
  })

  it('compares images on pixels valid in both', () => {
    const c = compareImages(Float32Array.of(1, 0, 2, 3), Float32Array.of(1.5, 0, 0, 3))
    expect(c.maskMismatch).toBeCloseTo(1 / 3, 12)
    expect(c.diff.count).toBe(2)
    expect(c.diff.max).toBeCloseTo(0.5, 12)
  })

  it('finds each point of one cloud in another regardless of order', () => {
    const a = Float32Array.of(0, 0, 0, 0.01, 0, 0, 0, 0.02, 0.003)
    const b = Float32Array.of(0, 0.02, 0.003, 0.0101, 0, 0, 0, 0, 0)
    const d = nearestDistances(a, b, 0.004)
    expect(d.max).toBeCloseTo(0.0001, 6)
    expect(nearestDistances(Float32Array.of(1, 1, 1), b, 0.004).max).toBe(Infinity)
  })

  it('negates the area-weighted normal when the winding flips', () => {
    const positions = Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0)
    const up = areaAndNormal({ positions, indices: Uint32Array.of(0, 1, 2) })
    const down = areaAndNormal({ positions, indices: Uint32Array.of(0, 2, 1) })
    expect(up.area).toBeCloseTo(0.5, 12)
    expect(up.normal).toEqual([0, 0, 0.5])
    expect(down.normal).toEqual([0, 0, -0.5])
    expect(indicesInRange({ positions, indices: Uint32Array.of(0, 1, 3) })).toBe(false)
  })
})
