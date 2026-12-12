import type { Mat4, MeshData } from '@monoclejs/fusion'
import { describe, expect, it } from 'vitest'
import type { RebuildFrame, RebuildSetup } from './protocol'
import { type RebuildEngine, RebuildHost } from './rebuildHost'

const SETUP: RebuildSetup = {
  grid: { origin: [0, 0, 0], voxelSize: 0.002, dims: [4, 4, 4] },
  camera: { fx: 5, fy: 5, cx: 2, cy: 1.5, width: 4, height: 3 },
  depth: { scale: 0.001, minDepth: 0.2, maxDepth: 3, edges: null },
  truncation: 0.01,
  colour: true,
}

class FakeEngine implements RebuildEngine {
  fused: { raw: number[]; pose: number[]; colour: boolean }[] = []
  destroyed = false
  integrate(raw: Uint16Array, pose: Mat4, colour?: Uint8ClampedArray): void {
    this.fused.push({ raw: Array.from(raw), pose: Array.from(pose), colour: colour !== undefined })
  }
  async mesh(minWeight: number): Promise<MeshData> {
    return { positions: Float32Array.of(minWeight), indices: new Uint32Array(0) }
  }
  destroy(): void {
    this.destroyed = true
  }
}

/** A "PNG" the fake decoder reads: its first byte is every sample, its second the width. */
function frame(value: number, extra: Partial<RebuildFrame> = {}, width = 4): RebuildFrame {
  return { depth: Uint8Array.of(value, width), pose: [value, ...new Array(15).fill(0)], ...extra }
}

function setup(options: { colourFails?: boolean } = {}) {
  const engines: FakeEngine[] = []
  const host = new RebuildHost({
    createEngine: async () => {
      const engine = new FakeEngine()
      engines.push(engine)
      return engine
    },
    decodeDepth: async (png) => {
      if (png[0] === 0) throw new Error('corrupt')
      return { width: png[1]!, height: 3, data: new Uint16Array(png[1]! * 3).fill(png[0]!) }
    },
    decodeColour: async (_image, width, height) => {
      if (options.colourFails) throw new Error('bad jpeg')
      return new Uint8ClampedArray(width * height * 4)
    },
  })
  return { host, engines }
}

const jpeg = { type: 'image/jpeg' as const, data: Uint8Array.of(0xff, 0xd8) }

describe('RebuildHost', () => {
  it('fuses each frame at its pose, with its colour, and meshes', async () => {
    const { host, engines } = setup()
    await host.call('rebuildBegin', SETUP)
    expect(host.open).toBe(true)
    const result = await host.call('rebuildFrames', {
      frames: [frame(7, { colour: jpeg }), frame(9)],
    })
    expect(result).toEqual({ fused: 2 })
    const engine = engines[0]!
    expect(engine.fused.map((f) => [f.raw[0], f.pose[0], f.colour])).toEqual([
      [7, 7, true],
      [9, 9, false],
    ])
    const mesh = (await host.call('rebuildMesh', {})) as MeshData
    expect(mesh.positions[0]).toBe(1)
    await host.call('rebuildEnd', {})
    expect(engine.destroyed).toBe(true)
    expect(host.open).toBe(false)
  })

  it('leaves out frames that do not decode or are the wrong size', async () => {
    const { host, engines } = setup()
    await host.call('rebuildBegin', SETUP)
    const result = await host.call('rebuildFrames', {
      frames: [frame(0), frame(5, {}, 8), frame(6)],
    })
    expect(result).toEqual({ fused: 1 })
    expect(engines[0]!.fused.map((f) => f.raw[0])).toEqual([6])
  })

  it('fuses the depth without its colour when the colour does not decode', async () => {
    const { host, engines } = setup({ colourFails: true })
    await host.call('rebuildBegin', SETUP)
    await host.call('rebuildFrames', { frames: [frame(4, { colour: jpeg })] })
    expect(engines[0]!.fused.map((f) => f.colour)).toEqual([false])
  })

  it('ignores colour when the volume keeps none', async () => {
    const { host, engines } = setup()
    await host.call('rebuildBegin', { ...SETUP, colour: false })
    await host.call('rebuildFrames', { frames: [frame(4, { colour: jpeg })] })
    expect(engines[0]!.fused.map((f) => f.colour)).toEqual([false])
  })

  it('frees the last volume when a new rebuild begins', async () => {
    const { host, engines } = setup()
    await host.call('rebuildBegin', SETUP)
    await host.call('rebuildBegin', SETUP)
    expect(engines.map((e) => e.destroyed)).toEqual([true, false])
  })

  it('refuses frames and meshes with no rebuild open', async () => {
    const { host } = setup()
    await expect(host.call('rebuildFrames', { frames: [frame(3)] })).rejects.toThrow(/No rebuild/)
    await expect(host.call('rebuildMesh', {})).rejects.toThrow(/No rebuild/)
  })

  it('frees an engine whose begin was overtaken by an end', async () => {
    const { host, engines } = setup()
    const begun = host.call('rebuildBegin', SETUP) as Promise<unknown>
    await host.call('rebuildEnd', {})
    await expect(begun).rejects.toThrow(/ended/)
    expect(engines[0]!.destroyed).toBe(true)
    expect(host.open).toBe(false)
  })
})
