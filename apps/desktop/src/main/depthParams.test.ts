import { describe, expect, it } from 'vitest'
import { depthStreamParams } from './depthParams'

describe('depthStreamParams', () => {
  it('passes a known sensor and an optional uri', () => {
    expect(depthStreamParams({ sensor: 'fake' })).toEqual({ sensor: 'fake' })
    expect(depthStreamParams({ sensor: 'openni2', uri: '2bc5/0403@0/11' })).toEqual({
      sensor: 'openni2',
      uri: '2bc5/0403@0/11',
    })
  })

  it('drops fields the sidecar should not receive', () => {
    expect(depthStreamParams({ sensor: 'fake', jobId: 'x', framesDir: '/etc' })).toEqual({
      sensor: 'fake',
    })
  })

  it('refuses anything else', () => {
    expect(() => depthStreamParams(null)).toThrow(/request object/)
    expect(() => depthStreamParams({ sensor: 'kinect' })).toThrow(/sensor must be/)
    expect(() => depthStreamParams({ sensor: 'fake', uri: 7 })).toThrow(/uri/)
    expect(() => depthStreamParams({ sensor: 'fake', uri: 'x'.repeat(300) })).toThrow(/uri/)
  })
})
