import {
  CpuFusion,
  type DepthImage,
  invertRigid,
  type Mat4,
  transformPoint,
  type Vec3,
} from '@monoclejs/fusion'
import {
  box,
  cylinderY,
  lookAt,
  renderDepth,
  testCamera,
  turnedAboutY,
  turntableRig,
  union,
} from '@monoclejs/fusion/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SensorMeta } from '../../../../shared/sensorRelay'
import {
  boundedGrid,
  CAPTURE_TIMEOUT_MS,
  type TurntableEngine,
  TurntableHost,
} from './turntableHost'

const DEG = Math.PI / 180

function metaFor(k: {
  fx: number
  fy: number
  cx: number
  cy: number
  width: number
  height: number
}): SensorMeta {
  return {
    name: 'test',
    uri: 'test://',
    width: k.width,
    height: k.height,
    k: [
      [k.fx, 0, k.cx],
      [0, k.fy, k.cy],
      [0, 0, 1],
    ],
  }
}

/** Millimetres as the sensor sends them, with a little noise. */
function raw(depth: DepthImage, noiseMm = 0, seed = 1): Uint16Array {
  let s = seed
  const out = new Uint16Array(depth.data.length)
  for (let i = 0; i < out.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    const noise = noiseMm * ((s / 0x7fffffff) * 2 - 1)
    const z = depth.data[i]!
    out[i] = z > 0 ? Math.round(z * 1000 + noise) : 0
  }
  return out
}

function cpuHost(previews: Mat4[] = []): TurntableHost {
  return new TurntableHost({
    createEngine: async (options): Promise<TurntableEngine> => ({
      backend: new CpuFusion(options),
      kind: 'cpu',
      preview: (pose) => previews.push(pose),
    }),
  })
}

let frameNumber = 0
function send(host: TurntableHost, depth: Uint16Array, width: number, height: number): void {
  host.onFrame({ index: frameNumber++, deviceTimeUs: 0, hostTime: 0, width, height, depth })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('TurntableHost, a scan', () => {
  it('fuses the median of each stop at the motor angle into the true shape', async () => {
    const k = testCamera(160, 120)
    const rig = turntableRig(k)
    const previews: Mat4[] = []
    const host = cpuHost(previews)
    host.onMeta(metaFor(k))
    const begun = await host.begin({ axis: rig.axis, crop: rig.crop, voxel: 0.003 })
    expect(begun.engine).toBe('cpu')

    const stops = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330]
    for (const degrees of stops) {
      const result = host.capture({ degrees, frames: 3, fuse: true })
      const exact = rig.frameAt(degrees)
      for (let n = 0; n < 3; n++) send(host, raw(exact, 1.5, degrees * 7 + n), k.width, k.height)
      const stop = await result
      expect(stop.degrees).toBe(degrees)
      expect(stop.frames).toHaveLength(3)
      expect(stop.fused).toBe(true)
      expect(stop.valid).toBeGreaterThan(0.5)
    }
    expect(previews).toHaveLength(stops.length)

    const mesh = await host.mesh({})
    const vertices = mesh.positions.length / 3
    expect(vertices).toBeGreaterThan(200)
    let sum = 0
    for (let i = 0; i < vertices; i++) {
      const p: Vec3 = [
        mesh.positions[i * 3]!,
        mesh.positions[i * 3 + 1]!,
        mesh.positions[i * 3 + 2]!,
      ]
      sum += rig.errorAt(p)
    }
    expect(sum / vertices).toBeLessThan(0.002)
  })

  it("keeps a finished scan's surface on show until it is released", async () => {
    const k = testCamera(160, 120)
    const rig = turntableRig(k)
    const host = cpuHost()
    host.onMeta(metaFor(k))
    const setup = { axis: rig.axis, crop: rig.crop, voxel: 0.004 }

    // A scan ended before any stop was fused has nothing to show.
    await host.begin(setup)
    expect(host.showsSurface).toBe(true)
    host.end()
    expect(host.showsSurface).toBe(false)

    await host.begin(setup)
    const stop = host.capture({ degrees: 0, frames: 1, fuse: true })
    send(host, raw(rig.frameAt(0)), k.width, k.height)
    await stop
    host.end()
    expect(host.fusing).toBe(false)
    expect(host.showsSurface).toBe(true)
    host.release()
    expect(host.showsSurface).toBe(false)
  })

  it('takes only frames that arrive after the stop was asked for', async () => {
    const k = testCamera(32, 24)
    const host = cpuHost()
    host.onMeta(metaFor(k))
    const blank = new Uint16Array(k.width * k.height)
    send(host, blank.fill(500), k.width, k.height)
    const pending = host.capture({ degrees: 0, frames: 2, fuse: false })
    send(host, new Uint16Array(k.width * k.height).fill(700), k.width, k.height)
    send(host, new Uint16Array(k.width * k.height).fill(702), k.width, k.height)
    const stop = await pending
    expect(stop.frames).toEqual([frameNumber - 2, frameNumber - 1])
    expect(stop.valid).toBe(1)
  })

  it('serves stops in the order they were asked for', async () => {
    const k = testCamera(16, 12)
    const host = cpuHost()
    host.onMeta(metaFor(k))
    const first = host.capture({ degrees: 10, frames: 1, fuse: false })
    const second = host.capture({ degrees: 20, frames: 1, fuse: false })
    const a = frameNumber
    send(host, new Uint16Array(k.width * k.height).fill(600), k.width, k.height)
    send(host, new Uint16Array(k.width * k.height).fill(600), k.width, k.height)
    expect((await first).frames).toEqual([a])
    expect((await second).frames).toEqual([a + 1])
  })

  it('refuses to fuse before a scan begins, or without a sensor', async () => {
    const host = cpuHost()
    expect(() => host.capture({ degrees: 0, frames: 1, fuse: false })).toThrow(/No depth camera/)
    host.onMeta(metaFor(testCamera(16, 12)))
    expect(() => host.capture({ degrees: 0, frames: 1, fuse: true })).toThrow(/begin a scan/)
    expect(() => host.capture({ degrees: Number.NaN, frames: 1, fuse: false })).toThrow(/angle/)
    expect(() => host.capture({ degrees: 0, frames: 0, fuse: false })).toThrow(/frames per stop/)
  })

  it('fails a stop when the sensor goes quiet or the stream ends', async () => {
    vi.useFakeTimers()
    const host = cpuHost()
    host.onMeta(metaFor(testCamera(16, 12)))
    const quiet = host.capture({ degrees: 0, frames: 2, fuse: false })
    const rejected = expect(quiet).rejects.toThrow(/no frames for 5 seconds/)
    vi.advanceTimersByTime(CAPTURE_TIMEOUT_MS + 1)
    await rejected

    const waiting = host.capture({ degrees: 5, frames: 2, fuse: false })
    host.onEnd()
    await expect(waiting).rejects.toThrow(/stopped sending/)
    expect(() => host.capture({ degrees: 5, frames: 1, fuse: false })).toThrow(/stopped sending/)
  })
})

describe('TurntableHost, calibration', () => {
  it('solves the axis from a board turned through the stops', async () => {
    const k = testCamera(320, 240)
    const centre: [number, number, number] = [0, 0.1, 0.8]
    const platter = cylinderY([0, 0.105, 0.8], 0.1, 0.005)
    const board = box([0.01, 0.04, 0.8], [0.08, 0.06, 0.002])
    const camera = lookAt([0, -0.25, 0.15], [0, 0.04, 0.8])
    const host = cpuHost()
    host.onMeta(metaFor(k))
    for (const degrees of [-60, -45, -30, -15, 0, 15, 30, 45, 60]) {
      const pending = host.capture({ degrees, frames: 1, fuse: false })
      const depth = renderDepth(
        union(platter, turnedAboutY(board, centre, degrees * DEG)),
        k,
        camera,
      )
      send(host, raw(depth), k.width, k.height)
      await pending
    }
    const result = host.calibrate({})
    expect(result.used).toBe(9)
    expect(result.axis.direction).toBe(1)
    expect(Math.abs(result.angleScale - 1)).toBeLessThan(0.03)

    const toCamera = invertRigid(camera)
    const up = transformPoint(toCamera, [0, -1, 0]).map((v, i) => v - toCamera[12 + i]!) as Vec3
    const dot = result.axis.axis.reduce((s, v, i) => s + v * up[i]!, 0)
    expect(Math.acos(Math.min(1, dot)) / DEG).toBeLessThan(0.6)

    // The kept stops are used once.
    expect(() => host.calibrate({})).toThrow(/at least 3 stops/)
  })

  it('starts a sweep afresh, forgetting stops from one that was cut short', async () => {
    const k = testCamera(16, 12)
    const host = cpuHost()
    host.onMeta(metaFor(k))
    for (const degrees of [-60, -45, -30]) {
      const pending = host.capture({ degrees, frames: 1, fuse: false })
      send(host, new Uint16Array(k.width * k.height).fill(700), k.width, k.height)
      await pending
    }
    expect(await host.call('startSweep', {})).toBeNull()
    expect(() => host.calibrate({})).toThrow(/got 0/)
  })
})

describe('boundedGrid', () => {
  it('keeps the asked voxel when the cylinder fits, and coarsens it when not', () => {
    const rig = turntableRig(testCamera(16, 12))
    const setup = { axis: rig.axis, crop: rig.crop, voxel: 0.002 }
    const fine = boundedGrid(setup)
    expect(fine.voxelSize).toBe(0.002)
    const capped = boundedGrid(setup, 50_000)
    expect(capped.voxelSize).toBeGreaterThan(0.002)
    expect(capped.dims[0] * capped.dims[1] * capped.dims[2]).toBeLessThanOrEqual(50_000)
    expect(() => boundedGrid({ ...setup, voxel: 0 })).toThrow(/positive/)
  })
})
