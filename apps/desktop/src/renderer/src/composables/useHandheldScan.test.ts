import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FusionReport, HandheldScanResult } from '../workers/fusion/protocol'

const hoisted = vi.hoisted(() => ({
  staged: [] as { kind: string; bytes: Uint8Array }[],
  sessionId: null as string | null,
}))

vi.mock('../stores/capture', () => ({
  useCaptureStore: () => ({
    get sessionId() {
      return hoisted.sessionId
    },
    stageDepthHandheld: async (bytes: Uint8Array) => {
      hoisted.staged.push({ kind: 'record', bytes })
    },
    stageFusedMesh: async (bytes: Uint8Array) => {
      hoisted.staged.push({ kind: 'mesh', bytes })
    },
  }),
}))

import { useHandheldScan } from './useHandheldScan'

const SCAN: HandheldScanResult = {
  preset: 'room',
  grid: { origin: [-2.56, -2.56, -1], voxelSize: 0.02, dims: [256, 256, 256] },
  truncation: 0.08,
  camera: { fx: 570, fy: 570, cx: 320, cy: 240, width: 640, height: 480 },
  depth: { scale: 0.001, minDepth: 0.3, maxDepth: 4, edges: null },
  engine: 'gpu',
  frames: [
    {
      frame: 1,
      hostTime: 10,
      status: 'first',
      fused: true,
      relocalised: false,
      colour: false,
      pose: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      viewDepth: 0.8,
    },
  ],
  skipped: 0,
}

const TRIANGLE = { positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }

function fakeRelay(
  answers: Record<string, unknown> = {},
  recording: { record?: Promise<string> } = {},
) {
  let listener: ((report: FusionReport) => void) | null = null
  const calls: string[] = []
  const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  const relay = {
    status: ref<'idle' | 'starting' | 'streaming' | 'stopping'>('streaming'),
    fusion: {
      call: vi.fn((method: string) => {
        calls.push(method)
        if (method in answers) {
          const answer = answers[method]
          return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
        }
        return new Promise((resolve, reject) => pending.set(method, { resolve, reject }))
      }),
    },
    onReport: (fn: (report: FusionReport) => void) => {
      listener = fn
      return () => (listener = null)
    },
    record: vi.fn((_sessionId: string) => {
      calls.push('record')
      return recording.record ?? Promise.resolve('recording')
    }),
    endRecording: vi.fn(() => {
      calls.push('endRecording')
      return Promise.resolve({
        dir: '/tmp/s/frames/recording',
        frames: 12,
        startedAt: 'a',
        endedAt: 'b',
        dropped: 0,
      })
    }),
  }
  return {
    relay: relay as never,
    calls,
    report: (report: FusionReport) => listener?.(report),
    reject: (method: string, error: Error) => pending.get(method)?.reject(error),
  }
}

const ANSWERS = {
  handheldBegin: { preset: 'room', grid: SCAN.grid, truncation: 0.08, engine: 'gpu' },
  handheldStop: SCAN,
  handheldMesh: TRIANGLE,
  handheldEnd: null,
}

/** A scan of `count` fused frames, numbered from 1, sliding along x. */
function longScan(count: number): HandheldScanResult {
  return {
    ...SCAN,
    frames: Array.from({ length: count }, (_, i) => ({
      ...SCAN.frames[0]!,
      frame: 1 + i,
      status: i === 0 ? ('first' as const) : ('good' as const),
      pose: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i * 0.01, 0, 0, 1],
    })),
  }
}

/** The recording of frames 1 to `count`: its index, then each file's name as its bytes. */
function fakeRecording(count: number, depthRead?: Promise<void>) {
  const index = Array.from({ length: count }, (_, i) =>
    JSON.stringify({ file: `depth/${String(i).padStart(6, '0')}.png`, index: 1 + i }),
  ).join('\n')
  return async (request: { files: string[] }) => {
    if (request.files[0] !== 'frames.jsonl') await depthRead
    return request.files.map((file) =>
      new TextEncoder().encode(file === 'frames.jsonl' ? index : file),
    ) as Uint8Array<ArrayBuffer>[]
  }
}

const REBUILT = { positions: new Float32Array(12), indices: new Uint32Array([0, 1, 2, 1, 2, 3]) }

/** Vertices in a staged PLY: 3 for the live triangle, 4 for the rebuilt surface. */
function vertices(ply: Uint8Array): number {
  return Number(/element vertex (\d+)/.exec(new TextDecoder().decode(ply))![1])
}

const REBUILD_ANSWERS = {
  ...ANSWERS,
  handheldStop: longScan(12),
  rebuildBegin: null,
  rebuildFrames: { fused: 12 },
  rebuildMesh: REBUILT,
  rebuildEnd: null,
}

describe('useHandheldScan', () => {
  beforeEach(() => {
    hoisted.staged = []
    hoisted.sessionId = null
  })

  it('records the scan and stages the surface rebuilt from its frames', async () => {
    hoisted.sessionId = '/tmp/s'
    const env = fakeRelay(REBUILD_ANSWERS)
    const scan = useHandheldScan(env.relay, fakeRecording(12))
    expect(await scan.begin('room')).toBe(true)
    expect(await scan.finish()).toBe(true)
    expect(env.calls).toEqual([
      'record',
      'handheldBegin',
      'handheldStop',
      'endRecording',
      'handheldMesh',
      'handheldEnd',
      'rebuildBegin',
      'rebuildFrames',
      'rebuildMesh',
      'rebuildEnd',
    ])
    expect(vertices(hoisted.staged[1]!.bytes)).toBe(4)
    const record = JSON.parse(new TextDecoder().decode(hoisted.staged[0]!.bytes))
    expect(record.recording).toEqual({ folder: 'recording', frames: 12, dropped: 0 })
    expect(record.rebuild.frames).toBe(12)
    expect(record.rebuild.grid.voxelSize).toBeLessThan(SCAN.grid.voxelSize)
    expect(scan.outcome.value).toMatchObject({ frames: 12, note: null })
    expect(scan.outcome.value!.voxel).toBe(record.rebuild.grid.voxelSize)
  })

  it('keeps the live surface, and says why, when the rebuild fails', async () => {
    hoisted.sessionId = '/tmp/s'
    const env = fakeRelay({ ...REBUILD_ANSWERS, rebuildBegin: new Error('out of memory') })
    const scan = useHandheldScan(env.relay, fakeRecording(12))
    await scan.begin('room')
    expect(await scan.finish()).toBe(true)
    expect(vertices(hoisted.staged[1]!.bytes)).toBe(3)
    expect(scan.outcome.value).toMatchObject({
      voxel: null,
      note: expect.stringMatching(/out of memory/),
    })
    const record = JSON.parse(new TextDecoder().decode(hoisted.staged[0]!.bytes))
    expect(record.recording.folder).toBe('recording')
    expect(record.rebuild).toBeUndefined()
  })

  it('scans on with the live surface when the frames cannot be recorded', async () => {
    hoisted.sessionId = '/tmp/s'
    const env = fakeRelay(REBUILD_ANSWERS, { record: Promise.reject(new Error('disk full')) })
    const scan = useHandheldScan(env.relay, fakeRecording(12))
    expect(await scan.begin('room')).toBe(true)
    expect(await scan.finish()).toBe(true)
    expect(env.calls.filter((c) => c.startsWith('rebuild') || c === 'endRecording')).toEqual([])
    expect(scan.outcome.value?.note).toMatch(/could not be recorded \(disk full\)/)
    expect(vertices(hoisted.staged[1]!.bytes)).toBe(3)
  })

  it('keeps the live surface when the user skips the rebuild', async () => {
    hoisted.sessionId = '/tmp/s'
    let release = () => {}
    const depthRead = new Promise<void>((resolve) => (release = resolve))
    const env = fakeRelay(REBUILD_ANSWERS)
    const scan = useHandheldScan(env.relay, fakeRecording(12, depthRead))
    await scan.begin('room')
    const finished = scan.finish()
    await vi.waitFor(() => expect(scan.phase.value).toBe('refining'))
    scan.skipRefine()
    release()
    expect(await finished).toBe(true)
    expect(env.calls).not.toContain('rebuildFrames')
    expect(env.calls).toContain('rebuildEnd')
    expect(vertices(hoisted.staged[1]!.bytes)).toBe(3)
    expect(scan.outcome.value).toMatchObject({ voxel: null, note: null })
  })

  it('needs the depth camera streaming', async () => {
    const env = fakeRelay(ANSWERS)
    ;(env.relay as { status: { value: string } }).status.value = 'idle'
    const scan = useHandheldScan(env.relay)
    expect(await scan.begin('room')).toBe(false)
    expect(scan.error.value).toMatch(/Start the depth camera/)
    expect(env.calls).toEqual([])
  })

  it('begins, follows the status, and stages the record before the surface', async () => {
    const env = fakeRelay(ANSWERS)
    const scan = useHandheldScan(env.relay)
    expect(await scan.begin('room')).toBe(true)
    expect(scan.phase.value).toBe('scanning')
    const status = { state: 'tracking', fused: 12 } as never
    env.report({ type: 'handheld', status })
    expect(scan.status.value).toBe(status)

    expect(await scan.finish()).toBe(true)
    expect(env.calls).toEqual(['handheldBegin', 'handheldStop', 'handheldMesh', 'handheldEnd'])
    expect(hoisted.staged.map((s) => s.kind)).toEqual(['record', 'mesh'])
    const record = JSON.parse(new TextDecoder().decode(hoisted.staged[0]!.bytes))
    expect(record.frames[0].pose).toEqual([
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ])
    expect(scan.summary.value).toMatchObject({ frames: 1, fused: 1 })
    expect(scan.phase.value).toBe('idle')
  })

  it('stages nothing when nothing was fused, and says why', async () => {
    const env = fakeRelay({
      ...ANSWERS,
      handheldMesh: { positions: new Float32Array(0), indices: new Uint32Array(0) },
    })
    const scan = useHandheldScan(env.relay)
    await scan.begin('object')
    expect(await scan.finish()).toBe(false)
    expect(scan.error.value).toMatch(/Nothing was fused/)
    expect(hoisted.staged).toEqual([])
    expect(env.calls.at(-1)).toBe('handheldEnd')
  })

  it('reports why a scan would not begin', async () => {
    const env = fakeRelay({ handheldBegin: new Error('WebGPU is not available here.') })
    const scan = useHandheldScan(env.relay)
    expect(await scan.begin('object')).toBe(false)
    expect(scan.error.value).toBe('WebGPU is not available here.')
    expect(scan.phase.value).toBe('idle')
  })

  it('drops a scan cancelled while starting, without an error', async () => {
    const env = fakeRelay({ handheldEnd: null })
    const scan = useHandheldScan(env.relay)
    const begun = scan.begin('object')
    scan.cancel()
    env.reject('handheldBegin', new Error('The scan ended.'))
    expect(await begun).toBe(false)
    expect(scan.error.value).toBeNull()
    expect(env.calls).toEqual(['handheldBegin', 'handheldEnd'])
  })

  it('does nothing on finish when no scan runs', async () => {
    const env = fakeRelay(ANSWERS)
    const scan = useHandheldScan(env.relay)
    expect(await scan.finish()).toBe(false)
    expect(env.calls).toEqual([])
  })
})
