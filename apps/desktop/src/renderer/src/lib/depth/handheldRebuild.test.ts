import { DEFAULT_DEPTH_INPUT, type MeshData, voxelCount } from '@monoclejs/fusion'
import { describe, expect, it } from 'vitest'
import type {
  FusionMethods,
  HandheldScanResult,
  RebuildFrame,
  RebuildMethod,
} from '../../workers/fusion/protocol'
import {
  MIN_REBUILD_FRAMES,
  REBUILD_BATCH,
  rebuildHandheld,
  rebuildPlan,
  type RebuildPorts,
  rebuildSetup,
  recordingIndex,
} from './handheldRebuild'

/** Camera to scan frame, column-major: `x` metres along x. */
const at = (x: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]

/** A person-preset scan whose frames look 0.9 m ahead as the camera slides along x. */
function scan(count: number, fusedEvery = 1): HandheldScanResult {
  return {
    preset: 'person',
    grid: { origin: [-1, -1, -0.1], voxelSize: 0.008, dims: [250, 250, 250] },
    truncation: 0.04,
    camera: { fx: 570, fy: 570, cx: 320, cy: 240, width: 640, height: 480 },
    depth: { ...DEFAULT_DEPTH_INPUT, maxDepth: 3 },
    engine: 'gpu',
    frames: Array.from({ length: count }, (_, i) => ({
      frame: 100 + i,
      hostTime: i / 30,
      status: i === 0 ? ('first' as const) : ('good' as const),
      fused: i % fusedEvery === 0,
      relocalised: false,
      colour: true,
      pose: at(i * 0.01),
      viewDepth: 0.9,
    })),
    skipped: 0,
  }
}

/** frames.jsonl for sensor frames `from` to `to`, colour on even ones. */
function jsonl(from: number, to: number): string {
  const lines: string[] = []
  for (let n = from; n <= to; n++) {
    const file = `depth/${String(n - from).padStart(6, '0')}.png`
    const color = n % 2 === 0 ? { color: `color/${String(n - from).padStart(6, '0')}.jpg` } : {}
    lines.push(JSON.stringify({ file, index: n, hostTime: 0, deviceTimeUs: 0, ...color }))
  }
  return `${lines.join('\n')}\n`
}

function fakePorts(index: string, options: { stopAfter?: number } = {}) {
  const calls: { method: RebuildMethod; params: unknown; transfer?: Transferable[] }[] = []
  const reads: string[][] = []
  const progress: [number, number][] = []
  const mesh: MeshData = { positions: Float32Array.of(1, 2, 3), indices: new Uint32Array(0) }
  const ports: RebuildPorts = {
    read: async (files) => {
      reads.push(files)
      return files.map((file) =>
        file === 'frames.jsonl' ? new TextEncoder().encode(index) : new TextEncoder().encode(file),
      ) as Uint8Array<ArrayBuffer>[]
    },
    call: async <M extends RebuildMethod>(
      method: M,
      params: FusionMethods[M]['params'],
      transfer?: Transferable[],
    ) => {
      calls.push({ method, params, transfer })
      const result =
        method === 'rebuildFrames'
          ? { fused: (params as { frames: RebuildFrame[] }).frames.length - 1 }
          : method === 'rebuildMesh'
            ? mesh
            : null
      return result as FusionMethods[M]['result']
    },
    progress: (done, total) => progress.push([done, total]),
    stopped: () => options.stopAfter !== undefined && progress.length >= options.stopAfter,
  }
  return { ports, calls, reads, progress, mesh }
}

describe('recordingIndex', () => {
  it('maps the sensor frame number to the files, skipping a cut-off line', () => {
    const index = recordingIndex(`${jsonl(4, 5)}{"file": "depth/0000`)
    expect([...index.entries()]).toEqual([
      [4, { file: 'depth/000000.png', color: 'color/000000.jpg' }],
      [5, { file: 'depth/000001.png' }],
    ])
  })
})

describe('rebuildPlan', () => {
  it('takes the fused frames the recording holds, at their poses', () => {
    const plan = rebuildPlan(scan(6, 2).frames, recordingIndex(jsonl(101, 105)))
    // Frames 100, 102 and 104 were fused; 100 was not recorded.
    expect(plan.map((f) => [f.depth, f.colour, f.pose[12]])).toEqual([
      ['depth/000001.png', 'color/000001.jpg', 0.02],
      ['depth/000003.png', 'color/000003.jpg', 0.04],
    ])
  })
})

describe('rebuildSetup', () => {
  it('fits a finer volume round where the scan looked', () => {
    const setup = rebuildSetup(scan(40), true)
    expect(setup.grid.voxelSize).toBeLessThan(0.008)
    expect(setup.grid.origin[2]).toBeGreaterThan(0.3)
    expect(voxelCount(setup.grid)).toBeLessThanOrEqual(24e6)
    expect(setup.colour).toBe(true)
    expect(setup.camera.width).toBe(640)
  })
})

describe('rebuildHandheld', () => {
  it('fuses every recorded fused frame in batches, then meshes and frees the volume', async () => {
    const count = 2 * REBUILD_BATCH + 3
    const { ports, calls, reads, progress, mesh } = fakePorts(jsonl(100, 100 + count - 1))
    const result = await rebuildHandheld(scan(count), ports)

    expect(calls.map((c) => c.method)).toEqual([
      'rebuildBegin',
      'rebuildFrames',
      'rebuildFrames',
      'rebuildFrames',
      'rebuildMesh',
      'rebuildEnd',
    ])
    expect(result).toMatchObject({ mesh, planned: count, fused: count - 3 })
    expect(progress).toEqual([
      [REBUILD_BATCH, count],
      [2 * REBUILD_BATCH, count],
      [count, count],
    ])
    // The index first, then depth and colour for each frame that has colour.
    expect(reads[0]).toEqual(['frames.jsonl'])
    expect(reads[1]!.slice(0, 3)).toEqual([
      'depth/000000.png',
      'color/000000.jpg',
      'depth/000001.png',
    ])
    const first = calls[1]!.params as { frames: RebuildFrame[] }
    expect(first.frames[0]!.colour?.type).toBe('image/jpeg')
    expect(first.frames[1]!.colour).toBeUndefined()
    expect(new TextDecoder().decode(first.frames[0]!.depth)).toBe('depth/000000.png')
    // Each frame's buffers go to the worker rather than being copied.
    expect(calls[1]!.transfer).toHaveLength(REBUILD_BATCH + REBUILD_BATCH / 2)
  })

  it('leaves the live surface when too little was recorded', async () => {
    const { ports, calls } = fakePorts(jsonl(100, 100 + MIN_REBUILD_FRAMES - 2))
    expect(await rebuildHandheld(scan(40), ports)).toBeNull()
    expect(calls).toEqual([])
  })

  it('gives up between batches when told to, and still frees the volume', async () => {
    const count = 3 * REBUILD_BATCH
    const { ports, calls } = fakePorts(jsonl(100, 100 + count - 1), { stopAfter: 1 })
    expect(await rebuildHandheld(scan(count), ports)).toBeNull()
    expect(calls.map((c) => c.method)).toEqual(['rebuildBegin', 'rebuildFrames', 'rebuildEnd'])
  })

  it('frees the volume when fusing fails', async () => {
    const { ports, calls } = fakePorts(jsonl(100, 140))
    const call = ports.call
    ports.call = (async (method: RebuildMethod, params: never, transfer?: Transferable[]) => {
      if (method === 'rebuildFrames') throw new Error('device lost')
      return call(method, params, transfer)
    }) as RebuildPorts['call']
    await expect(rebuildHandheld(scan(41), ports)).rejects.toThrow(/device lost/)
    expect(calls.map((c) => c.method)).toEqual(['rebuildBegin', 'rebuildEnd'])
  })
})
