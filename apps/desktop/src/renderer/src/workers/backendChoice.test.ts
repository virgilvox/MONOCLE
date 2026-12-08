import { describe, expect, it } from 'vitest'
import { openFirstBackend, type Backend, type OpenFailure } from './backendChoice'

function opener(results: Partial<Record<Backend, { session: string } | OpenFailure>>) {
  const tried: Backend[] = []
  const open = async (backend: Backend) => {
    tried.push(backend)
    return results[backend] ?? { reason: 'init-failed' as const, message: 'untested' }
  }
  return { open, tried }
}

describe('openFirstBackend', () => {
  it('uses WebGPU when it opens', async () => {
    const { open, tried } = opener({ webgpu: { session: 'gpu' } })
    expect(await openFirstBackend(['webgpu', 'wasm'], open)).toEqual({
      session: 'gpu',
      backend: 'webgpu',
    })
    expect(tried).toEqual(['webgpu'])
  })

  it('falls back to wasm when only the WebGPU model file is missing', async () => {
    const { open } = opener({
      webgpu: { reason: 'missing-model', message: 'model 404' },
      wasm: { session: 'cpu' },
    })
    expect(await openFirstBackend(['webgpu', 'wasm'], open)).toEqual({
      session: 'cpu',
      backend: 'wasm',
    })
  })

  it('reports the last failure when nothing opens', async () => {
    const { open } = opener({
      webgpu: { reason: 'init-failed', message: 'bad op' },
      wasm: { reason: 'missing-model', message: 'model 404' },
    })
    expect(await openFirstBackend(['webgpu', 'wasm'], open)).toEqual({
      reason: 'missing-model',
      message: 'model 404',
    })
  })

  it('reports a failure when there is nothing to try', async () => {
    const { open } = opener({})
    expect(await openFirstBackend([], open)).toMatchObject({ reason: 'init-failed' })
  })
})
