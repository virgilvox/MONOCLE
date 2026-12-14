import { describe, expect, it } from 'vitest'
import { currentMethod, methodsFor, methodSummary, settingsFor, type MethodFacts } from './methods'

const webcam: MethodFacts = {
  scanner: 'webcam',
  ciclopMode: 'turntable',
  depthMode: 'live',
  presetId: 'object-scan',
  effectiveBackend: 'depth-anything-v2-walk',
}

describe('currentMethod', () => {
  it('reads the method back from the scan settings', () => {
    expect(currentMethod(webcam)).toBe('object')
    expect(currentMethod({ ...webcam, presetId: 'quick-depth' })).toBe('snapshot')
    expect(currentMethod({ ...webcam, effectiveBackend: 'depth-anything-3' })).toBe('scene')
  })

  it('names the Ciclop mode and the depth camera import', () => {
    expect(currentMethod({ ...webcam, scanner: 'ciclop' })).toBe('ciclop-turntable')
    expect(currentMethod({ ...webcam, scanner: 'ciclop', ciclopMode: 'depth' })).toBe(
      'ciclop-depth',
    )
    expect(currentMethod({ ...webcam, scanner: 'ciclop', ciclopMode: 'laser' })).toBe(
      'ciclop-laser',
    )
    expect(currentMethod({ ...webcam, scanner: 'depth-camera' })).toBe('depth-live')
    expect(currentMethod({ ...webcam, scanner: 'depth-camera', depthMode: 'import' })).toBe(
      'depth-import',
    )
  })
})

describe('settingsFor', () => {
  it('pins Depth Anything 3 for a scene and always moves the camera there', () => {
    expect(settingsFor('scene')).toEqual({
      presetId: 'object-scan',
      backendOverride: 'depth-anything-3',
      motionLock: 'camera',
      backendLock: null,
    })
  })

  it('locks each hardware method to the engine that reads its capture', () => {
    expect(settingsFor('ciclop-laser').backendLock).toBe('ciclop-laser')
    expect(settingsFor('ciclop-turntable').backendLock).toBe('depth-anything-v2-walk')
    expect(settingsFor('depth-live').backendLock).toBe('depth-anything-v2-walk')
    expect(settingsFor('object').backendLock).toBeNull()
  })

  it('runs photogrammetry with a moving camera, whatever Settings pin', () => {
    const s = settingsFor('photogrammetry')
    expect(s).toMatchObject({ motionLock: 'camera', backendLock: 'photogrammetry' })
    expect(currentMethod({ ...webcam, effectiveBackend: 'photogrammetry' })).toBe('photogrammetry')
    expect(methodsFor('webcam').map((m) => m.id)).toContain('photogrammetry')
  })

  it('turns the object on the Ciclop turntable', () => {
    expect(settingsFor('ciclop-turntable').motionLock).toBe('object')
  })

  it('runs photogrammetry on the Ciclop with the object turning', () => {
    expect(settingsFor('ciclop-photogrammetry')).toMatchObject({
      motionLock: 'object',
      backendLock: 'photogrammetry',
    })
    expect(currentMethod({ ...webcam, scanner: 'ciclop', ciclopMode: 'photogrammetry' })).toBe(
      'ciclop-photogrammetry',
    )
  })

  it('runs Depth Anything on the Ciclop as a turned object', () => {
    expect(settingsFor('ciclop-depth-anything')).toMatchObject({
      motionLock: 'object',
      backendLock: 'depth-anything-v2-walk',
    })
    expect(currentMethod({ ...webcam, scanner: 'ciclop', ciclopMode: 'depth-anything' })).toBe(
      'ciclop-depth-anything',
    )
  })

  it('round-trips: a method chosen reads back as itself', () => {
    for (const id of ['object', 'scene', 'snapshot'] as const) {
      const s = settingsFor(id)
      const backend = s.backendOverride ?? 'depth-anything-v2-walk'
      expect(currentMethod({ ...webcam, presetId: s.presetId, effectiveBackend: backend })).toBe(id)
    }
  })
})

describe('methodsFor and methodSummary', () => {
  it('offers each scanner only its own methods', () => {
    expect(methodsFor('ciclop').map((m) => m.id)).toEqual([
      'ciclop-turntable',
      'ciclop-depth-anything',
      'ciclop-photogrammetry',
      'ciclop-laser',
      'ciclop-depth',
    ])
    expect(methodsFor('depth-camera').map((m) => m.id)).toEqual(['depth-live', 'depth-import'])
  })

  it('names the depth model only for an object scan', () => {
    expect(methodSummary('object', 'da2')).toEqual(['Webcam', 'Object scan', 'Depth Anything V2'])
    expect(methodSummary('scene', 'da2')).toEqual(['Webcam', 'Room or large scene'])
  })
})
