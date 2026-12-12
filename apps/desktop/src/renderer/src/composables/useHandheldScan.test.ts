import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FusionReport, HandheldScanResult } from '../workers/fusion/protocol'

const hoisted = vi.hoisted(() => ({
  staged: [] as { kind: string; bytes: Uint8Array }[],
}))

vi.mock('../stores/capture', () => ({
  useCaptureStore: () => ({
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
    },
  ],
  skipped: 0,
}

const TRIANGLE = { positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]) }

function fakeRelay(answers: Record<string, unknown> = {}) {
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

describe('useHandheldScan', () => {
  beforeEach(() => {
    hoisted.staged = []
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
