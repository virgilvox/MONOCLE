import { describe, expect, it } from 'vitest'
import type { FusionRequest } from '../workers/fusion/protocol'
import { FusionClient } from './fusionClient'

function client() {
  const sent: FusionRequest[] = []
  return { sent, client: new FusionClient((message) => sent.push(message)) }
}

describe('FusionClient', () => {
  it('settles each call with the reply that carries its id', async () => {
    const { sent, client: fusion } = client()
    const first = fusion.call('capture', { degrees: 0, frames: 5, fuse: true })
    const second = fusion.call('end', {})
    expect(sent.map((m) => (m.type === 'call' ? [m.id, m.method] : null))).toEqual([
      [1, 'capture'],
      [2, 'end'],
    ])
    expect(fusion.take({ type: 'result', id: 2, value: null })).toBe(true)
    expect(fusion.take({ type: 'failed', id: 1, message: 'no frames' })).toBe(true)
    await expect(second).resolves.toBeNull()
    await expect(first).rejects.toThrow('no frames')
    expect(fusion.pending).toBe(0)
  })

  it('leaves stats and unknown ids to others', () => {
    const { client: fusion } = client()
    expect(fusion.take({ type: 'result', id: 99, value: 1 })).toBe(false)
    expect(
      fusion.take({
        type: 'stats',
        stats: {
          meta: null,
          received: 0,
          missed: 0,
          fps: 0,
          latencyMs: { last: 0, mean: 0, max: 0 },
          ended: false,
        },
      }),
    ).toBe(false)
  })

  it('fails what is waiting when the worker goes away, and a call it could not send', async () => {
    const { client: fusion } = client()
    const waiting = fusion.call('mesh', {})
    fusion.failAll('worker stopped')
    await expect(waiting).rejects.toThrow('worker stopped')

    const broken = new FusionClient(() => {
      throw new Error('cannot post')
    })
    await expect(broken.call('end', {})).rejects.toThrow('cannot post')
    expect(broken.pending).toBe(0)
  })
})
