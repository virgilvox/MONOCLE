import type { CiclopScanOptions } from '@monoclejs/protocol'
import { describe, expect, it, vi } from 'vitest'
import {
  CICLOP_LASER_BACKEND,
  DEFAULT_IMPORT_FRAMES,
  importFrameBudget,
  PHOTOGRAMMETRY_BACKEND,
  scanRequest,
  syntheticRequest,
  type ScanRequestSettings,
} from './reconstructRequest'

const SETTINGS: ScanRequestSettings = {
  backend: 'depth-anything-v2-walk',
  quality: 'balanced',
  color: true,
  checkpoint: 'large',
  device: 'auto',
  output: 'mesh',
  depthModel: 'auto',
  markerless: false,
  refinePoses: true,
  splat: 'auto',
  photogrammetry: { engine: 'auto', detail: 'medium', depth: 'auto' },
}

const CAPTURE = { sessionId: '/tmp/s', motion: 'camera' as const }

describe('scanRequest', () => {
  it('sends the resolved settings with the capture they apply to', () => {
    const request = scanRequest(SETTINGS, { sessionId: '/tmp/s', motion: 'object' }, vi.fn())
    expect(request).toMatchObject({
      backend: 'depth-anything-v2-walk',
      quality: 'balanced',
      color: true,
      device: 'auto',
      output: 'mesh',
      sessionId: '/tmp/s',
      motion: 'object',
      depthModel: 'auto',
      markerless: false,
    })
  })

  it('passes markerless tracking on when the user turned it on', () => {
    expect(scanRequest({ ...SETTINGS, markerless: true }, CAPTURE, vi.fn()).markerless).toBe(true)
  })

  it('sends a checkpoint only to a scan that may run Depth Anything 3', () => {
    const da3 = scanRequest({ ...SETTINGS, backend: 'depth-anything-3' }, CAPTURE, vi.fn())
    expect(da3.checkpoint).toBe('large')
    // The Object scan of a moving camera may run DA3 ...
    expect(scanRequest(SETTINGS, CAPTURE, vi.fn()).checkpoint).toBe('large')
    // ... but not pinned to V2, nor for a turned object.
    const v2 = scanRequest({ ...SETTINGS, depthModel: 'da2' }, CAPTURE, vi.fn())
    expect(v2.checkpoint).toBeUndefined()
    const turned = scanRequest(SETTINGS, { ...CAPTURE, motion: 'object' }, vi.fn())
    expect(turned.checkpoint).toBeUndefined()
  })

  it('leaves the session out when there is none', () => {
    expect(
      scanRequest(SETTINGS, { ...CAPTURE, sessionId: null }, vi.fn()).sessionId,
    ).toBeUndefined()
  })

  it('reads the Ciclop options only for the laser backend, and copies them', () => {
    const options = { exposure: 1 } as unknown as CiclopScanOptions
    const read = vi.fn(() => options)

    expect(scanRequest(SETTINGS, CAPTURE, read).ciclop).toBeUndefined()
    expect(read).not.toHaveBeenCalled()

    const laser = scanRequest({ ...SETTINGS, backend: CICLOP_LASER_BACKEND }, CAPTURE, read)
    expect(laser.ciclop).toEqual(options)
    expect(laser.ciclop).not.toBe(options)
  })
})

describe('syntheticRequest', () => {
  it('asks for the synthetic mesh without color, on the chosen quality and device', () => {
    expect(syntheticRequest('high', 'cuda')).toEqual({
      backend: 'synthetic',
      quality: 'high',
      color: false,
      device: 'cuda',
      output: 'mesh',
    })
  })
})

describe('importFrameBudget', () => {
  it('uses an explicit budget first', () => {
    expect(importFrameBudget(5, 40)).toBe(5)
  })

  it('follows the preset target, or the default when the preset has none', () => {
    expect(importFrameBudget(undefined, 1)).toBe(1)
    expect(importFrameBudget(undefined, 0)).toBe(DEFAULT_IMPORT_FRAMES)
  })

  it('sends pose refinement, and splat and photogrammetry options only where they apply', () => {
    const mesh = scanRequest(SETTINGS, CAPTURE, vi.fn())
    expect(mesh.refinePoses).toBe(true)
    expect(mesh.splat).toBeUndefined()
    expect(mesh.photogrammetry).toBeUndefined()

    const splat = scanRequest(
      { ...SETTINGS, backend: 'depth-anything-3', output: 'gaussian', splat: 'quick' },
      CAPTURE,
      vi.fn(),
    )
    expect(splat.splat).toBe('quick')

    const photos = scanRequest(
      {
        ...SETTINGS,
        backend: PHOTOGRAMMETRY_BACKEND,
        photogrammetry: { engine: 'colmap', detail: 'full', depth: 'da2' },
      },
      CAPTURE,
      vi.fn(),
    )
    expect(photos.photogrammetry).toEqual({ engine: 'colmap', detail: 'full', depth: 'da2' })
    // The COLMAP engine may run Depth Anything 3 for depth, so the size goes too.
    expect(photos.checkpoint).toBe('large')
  })
})
