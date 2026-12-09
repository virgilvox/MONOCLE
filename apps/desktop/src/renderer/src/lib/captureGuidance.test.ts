import { describe, expect, it } from 'vitest'
import { coverageHint, gateGuidance } from './captureGuidance'

describe('gateGuidance', () => {
  it('talks about the camera when the camera moves', () => {
    expect(gateGuidance('move-more', 'camera').text).toBe('Move to a new angle')
    expect(gateGuidance('too-blurry', 'camera').tone).toBe('warn')
  })

  it('talks about the object when the object turns', () => {
    expect(gateGuidance('move-more', 'object').text).toBe('Turn the object a little more')
    expect(gateGuidance('hold-steady', 'object').text).toBe('Turning too fast, slow down')
    expect(gateGuidance('no-object', 'object')).toEqual({
      text: 'Put the object back where it was',
      tone: 'wait',
    })
  })

  it('marks kept frames as good either way', () => {
    expect(gateGuidance('first', 'object').tone).toBe('good')
    expect(gateGuidance('accepted', 'camera').tone).toBe('good')
  })
})

describe('coverageHint', () => {
  it('follows the motion until coverage is reached', () => {
    expect(coverageHint('multi-view', 'camera', 0, 40)).toMatch(/Move the camera/)
    expect(coverageHint('multi-view', 'object', 0, 40)).toMatch(/Turn the object slowly/)
    expect(coverageHint('multi-view', 'object', 10, 40)).toBe('Keep turning for a full circle')
    expect(coverageHint('multi-view', 'object', 40, 40)).toBe('Plenty of coverage, you can stop')
  })

  it('describes a snapshot as one frame', () => {
    expect(coverageHint('single', 'camera', 0, 1)).toBe('Capturing one sharp frame')
  })
})
