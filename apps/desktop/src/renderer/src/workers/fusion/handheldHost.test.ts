import {
  type Mat4,
  type MeshData,
  type TrackOutcome,
  type TrackStatus,
  VOLUME_PRESETS,
} from '@monoclejs/fusion'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DepthFrameMessage, EncodedImage, SensorMeta } from '../../../../shared/sensorRelay'
import {
  FIRST_FRAME_TIMEOUT_MS,
  type HandheldEngine,
  type HandheldEngineOptions,
  HandheldHost,
  type HandheldHostDeps,
  MESH_MIN_WEIGHT,
  PREVIEW_MS,
} from './handheldHost'
import type { HandheldStatus } from './protocol'

const WIDTH = 32
const HEIGHT = 24
const META: SensorMeta = {
  name: 'test',
  uri: 'test://',
  width: WIDTH,
  height: HEIGHT,
  k: [
    [30, 0, 16],
    [0, 30, 12],
    [0, 0, 1],
  ],
}

function shifted(x: number): Mat4 {
  return Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1])
}

function outcome(status: TrackStatus, pose: Mat4, fuse: boolean): TrackOutcome {
  return {
    pose,
    status,
    fused: status === 'good' && fuse,
    inlierShare: 0.8,
    freeShare: 0,
    rms: 0.001,
    jump: 0.001,
    jumpAngle: 0.001,
    conditioning: 50,
    residuals: 20_000,
    depthPixels: 25_000,
    iterations: 4,
    eigenvalues: [1, 1, 1, 1, 1, 1],
  }
}

/**
 * An engine whose tracker answers each frame when the test says: `settle`
 * the oldest open track with a status. Each tracked frame moves 1 cm along x.
 */
function fakeEngine() {
  const open: { resolve: (o: TrackOutcome) => void; initial: Mat4; fuse: boolean }[] = []
  let moved = 0
  const engine = {
    options: null as HandheldEngineOptions | null,
    fusedFirst: 0,
    tracked: [] as Uint16Array[],
    /** The colour each frame was fused or tracked with, first frame first. */
    colours: [] as (Uint8Array | Uint8ClampedArray | null)[],
    previews: [] as Mat4[],
    destroyed: false,
    failNext: null as Error | null,
    tracker: {
      fuseAt: (_raw: Uint16Array, _pose: Mat4, colour?: Uint8Array | Uint8ClampedArray) => {
        engine.fusedFirst++
        engine.colours.push(colour ?? null)
      },
      track: (
        raw: Uint16Array,
        initial: Mat4,
        fuse: boolean,
        colour?: Uint8Array | Uint8ClampedArray,
      ) => {
        engine.tracked.push(raw)
        engine.colours.push(colour ?? null)
        if (engine.failNext) {
          const error = engine.failNext
          engine.failNext = null
          return Promise.reject(error)
        }
        return new Promise<TrackOutcome>((resolve) => open.push({ resolve, initial, fuse }))
      },
      retrack: async (initial: Mat4) => outcome('failed', initial, false),
    },
    preview: (pose: Mat4) => engine.previews.push(pose),
    mesh: vi.fn(async (_minWeight: number): Promise<MeshData> => ({
      positions: new Float32Array(9),
      indices: new Uint32Array([0, 1, 2]),
    })),
    destroy: () => {
      engine.destroyed = true
    },
    /** Answer the oldest open track. */
    settle(status: TrackStatus = 'good'): void {
      const next = open.shift()
      if (!next) throw new Error('no track is waiting')
      moved += 0.01
      next.resolve(outcome(status, shifted(moved), next.fuse))
    },
    get waiting(): number {
      return open.length
    },
  }
  return engine
}

type FakeEngine = ReturnType<typeof fakeEngine>

/** A colour image whose first byte the fake decoder paints the frame with; 0 will not decode. */
function colourImage(shade: number): EncodedImage {
  return { type: 'image/jpeg', width: WIDTH, height: HEIGHT, data: Uint8Array.from([shade]) }
}

async function fakeDecode(
  image: Pick<EncodedImage, 'type' | 'data'>,
  width: number,
  height: number,
) {
  if (image.data[0] === 0) throw new Error('corrupt JPEG')
  return new Uint8ClampedArray(width * height * 4).fill(image.data[0]!)
}

function setup(
  options: {
    engine?: FakeEngine
    now?: () => number
    decode?: typeof fakeDecode
    liveColour?: HandheldHostDeps['liveColour']
  } = {},
) {
  const engine = options.engine ?? fakeEngine()
  const reports: HandheldStatus[] = []
  let clock = 0
  const host = new HandheldHost({
    createEngine: async (opts) => {
      engine.options = opts
      return engine as unknown as HandheldEngine
    },
    report: (status) => reports.push(status),
    ...(options.decode ? { decodeColour: options.decode } : {}),
    ...(options.liveColour ? { liveColour: options.liveColour } : {}),
    // Each reading moves the clock on: frames are 40 ms apart, so every
    // frame may draw a preview unless a test says otherwise.
    now: options.now ?? (() => (clock += 40)),
  })
  host.onMeta(META)
  let index = 100
  const send = (
    mm = 800,
    size: { width: number; height: number } = META,
    colour?: EncodedImage,
  ): DepthFrameMessage => {
    const frame = {
      index: index++,
      deviceTimeUs: 0,
      hostTime: 1000 + index / 30,
      width: size.width,
      height: size.height,
      depth: new Uint16Array(size.width * size.height).fill(mm),
      ...(colour ? { colour } : {}),
    }
    host.onFrame(frame)
    return frame
  }
  return { host, engine, reports, send }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => vi.useRealTimers())

describe('HandheldHost', () => {
  it('begins on the next frame, with the volume placed along its view', async () => {
    const { host, engine, send } = setup()
    const begun = host.begin({ preset: 'object' })
    expect(host.fusing).toBe(true)
    send(800)
    const result = await begun
    expect(engine.fusedFirst).toBe(1)
    const preset = VOLUME_PRESETS.object
    expect(result.grid.dims).toEqual([256, 256, 256])
    // The cube is centred 0.8 m ahead of the first camera, on its axis.
    const half = (256 * preset.voxel) / 2
    expect(result.grid.origin[0]).toBeCloseTo(-half, 9)
    expect(result.grid.origin[2]).toBeCloseTo(0.8 - half, 9)
    expect(engine.options!.fuse.truncation).toBe(preset.truncation)
    expect(engine.options!.depth.maxDepth).toBe(preset.maxDepth)
    expect(host.showsSurface).toBe(true)
  })

  it('needs a streaming sensor and a known preset', () => {
    const host = new HandheldHost({
      createEngine: async () => fakeEngine() as unknown as HandheldEngine,
      report: () => {},
    })
    expect(() => host.begin({ preset: 'object' })).toThrow(/No depth camera/)
    host.onMeta(META)
    expect(() => host.begin({ preset: 'car' as never })).toThrow(/no scan preset/)
  })

  it('gives up when no frame comes, and says so', async () => {
    vi.useFakeTimers()
    const { host, reports } = setup()
    const begun = host.begin({ preset: 'room' })
    vi.advanceTimersByTime(FIRST_FRAME_TIMEOUT_MS)
    await expect(begun).rejects.toThrow(/no frames/)
    expect(host.fusing).toBe(false)
    expect(reports.at(-1)).toMatchObject({ state: 'failed' })
  })

  it('tracks each frame and logs it under the sensor frame number', async () => {
    const { host, engine, send } = setup()
    const begun = host.begin({ preset: 'room' })
    const first = send()
    await begun
    const second = send()
    engine.settle('good')
    await flush()
    const third = send()
    engine.settle('failed')
    await flush()
    const scan = await host.stop()
    expect(scan.frames.map((f) => f.frame)).toEqual([first.index, second.index, third.index])
    expect(scan.frames.map((f) => f.status)).toEqual(['first', 'good', 'failed'])
    expect(scan.frames.map((f) => f.fused)).toEqual([true, true, false])
    expect(scan.frames[1]!.pose![12]).toBeCloseTo(0.01, 9)
    expect(scan.frames[2]!.pose).toBeNull()
    // Where the view's middle met the surface, for the rebuild's volume: fused frames only.
    expect(scan.frames.map((f) => f.viewDepth)).toEqual([0.8, 0.8, null])
    expect(scan.skipped).toBe(0)
    expect(engine.tracked).toHaveLength(2)
  })

  it('tracks with the colour of each frame, or on depth alone when it will not decode', async () => {
    const { host, engine, send, reports } = setup({ decode: fakeDecode })
    const begun = host.begin({ preset: 'room' })
    send(800, META, colourImage(9))
    await begun
    send(800, META, colourImage(0))
    await flush()
    engine.settle()
    await flush()
    send(800, META)
    engine.settle()
    await flush()
    send(800, META, colourImage(7))
    await flush()
    engine.settle()
    await flush()
    expect(engine.colours.map((c) => (c ? c[0] : null))).toEqual([9, null, null, 7])
    expect(engine.colours[0]).toHaveLength(WIDTH * HEIGHT * 4)
    // The first frame came with colour, so the volume keeps it.
    expect(engine.options!.colour).toBe(true)
    const scan = await host.stop()
    expect(scan.frames.map((f) => f.colour)).toEqual([true, false, false, true])
    expect(reports.at(-1)!.colour).toBe(false)
  })

  it('colours depth-only frames from the colour webcam, matched by read time', async () => {
    const registered = vi.fn((_hostTime: number, camera: { width: number; height: number }) =>
      new Uint8ClampedArray(camera.width * camera.height * 4).fill(5),
    )
    const { host, engine, send } = setup({ liveColour: { live: true, registered } })
    const begun = host.begin({ preset: 'person' })
    send()
    await begun
    expect(engine.options!.colour).toBe(true)
    expect(engine.colours[0]![0]).toBe(5)
    expect(registered).toHaveBeenCalledTimes(1)
    const scan = await host.stop()
    expect(scan.frames.map((f) => f.colour)).toEqual([true])
  })

  it('ignores colour when it has no decoder', async () => {
    const { host, engine, send } = setup()
    const begun = host.begin({ preset: 'room' })
    send(800, META, colourImage(9))
    await begun
    expect(engine.colours).toEqual([null])
    expect(engine.options!.colour).toBe(false)
  })

  it('tracks only the newest frame that waited, never falling behind', async () => {
    const { host, engine, send } = setup()
    const begun = host.begin({ preset: 'room' })
    send()
    await begun
    send()
    // Three frames arrive while the second is tracked: only the last is kept.
    send()
    send()
    const newest = send()
    engine.settle()
    await flush()
    expect(engine.waiting).toBe(1)
    engine.settle()
    await flush()
    const scan = await host.stop()
    expect(scan.frames.at(-1)!.frame).toBe(newest.index)
    expect(scan.frames).toHaveLength(3)
    expect(scan.skipped).toBe(2)
  })

  it('keeps the frame in flight when stopped, then meshes', async () => {
    const { host, engine, send } = setup()
    const begun = host.begin({ preset: 'room' })
    send()
    await begun
    send()
    await expect(host.mesh()).rejects.toThrow(/Stop the scan/)
    const stopped = host.stop()
    engine.settle()
    const scan = await stopped
    // The frame was fused before Stop landed, so it is in the log.
    expect(scan.frames).toHaveLength(2)
    send()
    expect(engine.tracked).toHaveLength(1)
    await host.mesh()
    expect(engine.mesh).toHaveBeenCalledWith(MESH_MIN_WEIGHT)
  })

  it('stops taking frames when the stream ends, keeping what it has', async () => {
    const { host, send, reports } = setup()
    const begun = host.begin({ preset: 'person' })
    send()
    await begun
    host.onEnd()
    expect(reports.at(-1)).toMatchObject({ state: 'stopped' })
    expect(reports.at(-1)!.error).toMatch(/stopped sending/)
    const scan = await host.stop()
    expect(scan.frames).toHaveLength(1)
  })

  it('reports a tracker error and takes no more frames', async () => {
    const { host, engine, send, reports } = setup()
    const begun = host.begin({ preset: 'room' })
    send()
    await begun
    engine.failNext = new Error('device lost')
    send()
    await flush()
    expect(reports.at(-1)).toMatchObject({ state: 'failed', error: 'device lost' })
    send()
    expect(engine.tracked).toHaveLength(1)
  })

  it('frees the engine at the end and keeps the surface on show until released', async () => {
    const { host, engine, send } = setup()
    const begun = host.begin({ preset: 'room' })
    send()
    await begun
    await host.stop()
    host.end()
    expect(engine.destroyed).toBe(true)
    expect(host.fusing).toBe(false)
    expect(host.showsSurface).toBe(true)
    host.release()
    expect(host.showsSurface).toBe(false)
    await expect(host.stop()).rejects.toThrow(/no hand-held scan/)
  })

  it('drops a scan that was still starting when it ended', async () => {
    const { host, engine, send } = setup()
    const begun = host.begin({ preset: 'room' })
    send()
    host.end()
    await expect(begun).rejects.toThrow(/ended/)
    await flush()
    expect(engine.destroyed).toBe(true)
    expect(host.fusing).toBe(false)
  })

  it('draws the preview from the tracked pose, at most every PREVIEW_MS', async () => {
    let now = 0
    const { host, engine, send } = setup({ now: () => now })
    const begun = host.begin({ preset: 'room' })
    send()
    await begun
    expect(engine.previews).toHaveLength(1)
    send()
    now += PREVIEW_MS / 2
    engine.settle()
    await flush()
    expect(engine.previews).toHaveLength(1)
    send()
    now += PREVIEW_MS
    engine.settle()
    await flush()
    expect(engine.previews).toHaveLength(2)
    expect(engine.previews[1]![12]).toBeCloseTo(0.02, 9)
  })

  it('ignores frames of another size', async () => {
    const { host, engine, send } = setup()
    const begun = host.begin({ preset: 'room' })
    send()
    await begun
    send(800, { width: 16, height: 12 })
    expect(engine.tracked).toHaveLength(0)
  })

  it('reports on a change of state at once, and otherwise every so often', async () => {
    let now = 0
    const { host, engine, send, reports } = setup({ now: () => now })
    const begun = host.begin({ preset: 'room' })
    expect(reports.at(-1)).toMatchObject({ state: 'starting' })
    send()
    await begun
    const afterFirst = reports.length
    send()
    now += 10
    engine.settle()
    await flush()
    // Same state, 10 ms later: nothing new to say yet.
    expect(reports).toHaveLength(afterFirst)
    for (let i = 0; i < 5; i++) {
      send()
      now += 10
      engine.settle('failed')
      await flush()
    }
    expect(reports.at(-1)).toMatchObject({ state: 'lost', advice: 'lost' })
  })
})
