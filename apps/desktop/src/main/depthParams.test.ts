import { describe, expect, it } from 'vitest'
import { depthStageRequest, depthStreamParams } from './depthParams'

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

describe('depthStageRequest', () => {
  const good = {
    sessionId: '/tmp/monocle-session-1',
    index: 3,
    captureTime: 1765400000.25,
    colorWidth: 640,
    colorHeight: 480,
  }

  it('passes a well-formed request and drops extra fields', () => {
    expect(depthStageRequest({ ...good, framesDir: '/etc', still: true })).toEqual({
      ...good,
      still: true,
    })
  })

  it('refuses bad numbers and missing fields', () => {
    expect(() => depthStageRequest({ ...good, index: -1 })).toThrow(/frame number/)
    expect(() => depthStageRequest({ ...good, index: 1.5 })).toThrow(/frame number/)
    expect(() => depthStageRequest({ ...good, colorWidth: 0 })).toThrow(/size/)
    expect(() => depthStageRequest({ ...good, captureTime: Number.NaN })).toThrow(/capture time/)
    expect(() => depthStageRequest({ ...good, sessionId: '' })).toThrow(/session id/)
    expect(() => depthStageRequest({ ...good, still: 'yes' })).toThrow(/still/)
  })
})
