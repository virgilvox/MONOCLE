import { describe, expect, it } from 'vitest'
import { frameTags, sensorRelayRequest } from './params'

describe('sensor relay requests', () => {
  it('accepts a source, a uri and a session id', () => {
    expect(sensorRelayRequest({ sensor: 'fake' })).toEqual({ sensor: 'fake' })
    expect(
      sensorRelayRequest({ sensor: 'openni2', uri: '2bc5/0403@0/11', sessionId: 's1' }),
    ).toEqual({
      sensor: 'openni2',
      uri: '2bc5/0403@0/11',
      sessionId: 's1',
    })
    expect(sensorRelayRequest({ sensor: 'fake', recordDir: '/etc' })).toEqual({ sensor: 'fake' })
    expect(sensorRelayRequest({ sensor: 'fake', scene: 'turntable' })).toEqual({
      sensor: 'fake',
      scene: 'turntable',
    })
  })

  it('rejects anything else', () => {
    expect(() => sensorRelayRequest(null)).toThrow()
    expect(() => sensorRelayRequest({ sensor: 'kinect' })).toThrow(/sensor must be/)
    expect(() => sensorRelayRequest({ sensor: 'fake', uri: 7 })).toThrow(/uri/)
    expect(() => sensorRelayRequest({ sensor: 'fake', uri: '' })).toThrow(/uri/)
    expect(() => sensorRelayRequest({ sensor: 'fake', uri: 'x'.repeat(300) })).toThrow(/uri/)
    expect(() => sensorRelayRequest({ sensor: 'fake', sessionId: 5 })).toThrow(/session id/)
    expect(() => sensorRelayRequest({ sensor: 'fake', sessionId: '' })).toThrow(/session id/)
    expect(() => sensorRelayRequest({ sensor: 'openni2', scene: 'turntable' })).toThrow(/scene/)
    expect(() => sensorRelayRequest({ sensor: 'fake', scene: 'orbit' })).toThrow(/scene/)
  })

  it('checks frame tags', () => {
    expect(frameTags({ degrees: 42.5 })).toEqual({ degrees: 42.5 })
    expect(frameTags({})).toEqual({})
    expect(frameTags({ degrees: 1, extra: 'x' })).toEqual({ degrees: 1 })
    expect(() => frameTags({ degrees: Number.NaN })).toThrow()
    expect(() => frameTags('30')).toThrow()
  })
})
