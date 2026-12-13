import { describe, expect, it } from 'vitest'
import { RECOMMENDED_BACKEND } from './capability'
import {
  backendSettings,
  engineLabel,
  mayRunDa3,
  objectScanDetail,
  resolveScanBackend,
} from './scanEngine'

// The preset cards and the capture store both call resolveScanBackend, so these
// tests pin the one rule that decides which engine actually runs.

describe('resolveScanBackend', () => {
  it('lets the machine recommendation stand in for an adaptive preset backend', () => {
    expect(resolveScanBackend('depth-anything-v2-walk', null, 'depth-anything-3')).toBe(
      'depth-anything-3',
    )
    expect(resolveScanBackend('depth-anything-3', null, 'depth-anything-v2-walk')).toBe(
      'depth-anything-v2-walk',
    )
  })

  it('keeps a purpose-pinned preset backend regardless of the recommendation', () => {
    expect(resolveScanBackend('depth-anything-v2-small', null, 'depth-anything-3')).toBe(
      'depth-anything-v2-small',
    )
    expect(resolveScanBackend('synthetic', null, 'depth-anything-3')).toBe('synthetic')
  })

  it('runs a turned object on the walk-around backend, which can mask it', () => {
    expect(resolveScanBackend('depth-anything-v2-walk', null, 'depth-anything-3', 'object')).toBe(
      'depth-anything-v2-walk',
    )
    expect(resolveScanBackend('depth-anything-v2-small', null, null, 'object')).toBe(
      'depth-anything-v2-small',
    )
    expect(resolveScanBackend('depth-anything-v2-walk', 'synthetic', null, 'object')).toBe(
      'synthetic',
    )
  })

  it('falls back to the preset backend when there is no recommendation yet', () => {
    expect(resolveScanBackend('depth-anything-v2-walk', null, null)).toBe('depth-anything-v2-walk')
  })

  it('lets an explicit Advanced pin win over everything', () => {
    expect(
      resolveScanBackend('depth-anything-v2-walk', 'depth-anything-3', 'depth-anything-v2-walk'),
    ).toBe('depth-anything-3')
    expect(resolveScanBackend('depth-anything-v2-small', 'synthetic', 'depth-anything-3')).toBe(
      'synthetic',
    )
  })

  it('runs the object scan by default on every machine', () => {
    expect(resolveScanBackend('depth-anything-v2-walk', null, RECOMMENDED_BACKEND)).toBe(
      'depth-anything-v2-walk',
    )
  })
})

describe('engineLabel', () => {
  it('names every engine a preset can resolve to', () => {
    expect(engineLabel('depth-anything-3')).toBe('Depth Anything 3 (whole scene)')
    expect(engineLabel('depth-anything-v2-walk')).toBe('Object scan')
    expect(engineLabel('depth-anything-v2-small')).toBe('Depth Anything V2 (single frame)')
    expect(engineLabel('synthetic')).toBe('Synthetic test mesh')
  })

  it('falls back to the id for an unknown backend', () => {
    expect(engineLabel('some-future-engine')).toBe('some-future-engine')
  })
})

describe('objectScanDetail', () => {
  it('names Depth Anything 3 only where the sidecar will run it', () => {
    expect(objectScanDetail(true, true)).toMatch(/Depth Anything 3 on your GPU/)
    expect(objectScanDetail(true, false)).toBe('Depth Anything V2')
    expect(objectScanDetail(false, true)).toBe('Depth Anything V2')
  })
})

describe('backendSettings', () => {
  it('offers only the settings a backend reads', () => {
    // The Object scan decimates to the tier too, so its Quality shows.
    expect(backendSettings('depth-anything-v2-walk')).toEqual({ quality: true, device: false })
    expect(backendSettings('depth-anything-3')).toEqual({ quality: true, device: true })
    expect(backendSettings('ciclop-laser')).toEqual({ quality: true, device: false })
  })
})

describe('mayRunDa3', () => {
  it('follows the sidecar: whole-scene DA3 always, the Object scan only when the camera moves and V2 is not pinned', () => {
    expect(mayRunDa3('depth-anything-3', 'da2', 'object')).toBe(true)
    expect(mayRunDa3('depth-anything-v2-walk', 'auto', 'camera')).toBe(true)
    expect(mayRunDa3('depth-anything-v2-walk', 'da3', 'camera')).toBe(true)
    expect(mayRunDa3('depth-anything-v2-walk', 'da2', 'camera')).toBe(false)
    expect(mayRunDa3('depth-anything-v2-walk', 'auto', 'object')).toBe(false)
    expect(mayRunDa3('ciclop-laser', 'auto', 'camera')).toBe(false)
  })
})
