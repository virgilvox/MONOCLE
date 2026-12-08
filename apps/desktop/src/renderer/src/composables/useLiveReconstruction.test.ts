import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCaptureStore } from '../stores/capture'
import { useLiveReconstruction } from './useLiveReconstruction'

type MeshNote = { meshPath: string; frameCount: number }

// A stand-in for the preload bridge: captures the mesh-update listener and lets
// each test resolve artifact reads in whatever order it wants.
function installApi() {
  let listener: ((note: MeshNote) => void) | null = null
  const reads = new Map<string, (bytes: Uint8Array) => void>()
  const api = {
    sidecar: {
      onMeshUpdate: vi.fn((fn: (note: MeshNote) => void) => {
        listener = fn
        return () => {
          listener = null
        }
      }),
      liveReconstruct: vi.fn(() => new Promise(() => {})),
      cancelReconstruct: vi.fn(() => Promise.resolve()),
    },
    readArtifact: vi.fn(
      ({ path }: { path: string }) =>
        new Promise<Uint8Array>((resolve) => {
          reads.set(path, resolve)
        }),
    ),
  }
  ;(globalThis as unknown as { window: unknown }).window = { api }
  return {
    emit: (note: MeshNote) => listener?.(note),
    resolveRead: (path: string, byte: number) => reads.get(path)?.(new Uint8Array([byte])),
  }
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('useLiveReconstruction mesh updates', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window
  })

  function startedLive() {
    const fake = installApi()
    const capture = useCaptureStore()
    capture.sessionId = '/tmp/monocle-session-test'
    const live = useLiveReconstruction()
    live.startLive()
    return { fake, live }
  }

  it('keeps the newest mesh when reads resolve out of order', async () => {
    const { fake, live } = startedLive()
    fake.emit({ meshPath: 'mesh_1.ply', frameCount: 1 })
    fake.emit({ meshPath: 'mesh_2.ply', frameCount: 2 })
    fake.resolveRead('mesh_2.ply', 2)
    await flush()
    fake.resolveRead('mesh_1.ply', 1)
    await flush()
    expect(live.liveMeshData.value?.[0]).toBe(2)
    expect(live.liveFrameCount.value).toBe(2)
  })

  it('keeps updating when notes arrive faster than reads finish', async () => {
    const { fake, live } = startedLive()
    fake.emit({ meshPath: 'mesh_1.ply', frameCount: 1 })
    fake.emit({ meshPath: 'mesh_2.ply', frameCount: 2 })
    fake.emit({ meshPath: 'mesh_3.ply', frameCount: 3 })
    // The oldest read finishes first while newer ones are still in flight; it is
    // newer than what is on screen, so it shows.
    fake.resolveRead('mesh_1.ply', 1)
    await flush()
    expect(live.liveFrameCount.value).toBe(1)
    fake.resolveRead('mesh_3.ply', 3)
    await flush()
    fake.resolveRead('mesh_2.ply', 2)
    await flush()
    expect(live.liveMeshData.value?.[0]).toBe(3)
  })

  it('ignores a read that resolves after the scan stopped', async () => {
    const { fake, live } = startedLive()
    fake.emit({ meshPath: 'mesh_1.ply', frameCount: 1 })
    live.stopLive()
    fake.resolveRead('mesh_1.ply', 1)
    await flush()
    expect(live.liveMeshData.value).toBeNull()
  })
})
