import type { CiclopScanOptions } from '@monoclejs/protocol'
import { describe, expect, it, vi } from 'vitest'
import {
  CICLOP_LASER_BACKEND,
  DEFAULT_IMPORT_FRAMES,
  importFrameBudget,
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
    })
  })

  it('sends a checkpoint only to Depth Anything 3', () => {
    expect(scanRequest(SETTINGS, CAPTURE, vi.fn()).checkpoint).toBeUndefined()
    const da3 = scanRequest({ ...SETTINGS, backend: 'depth-anything-3' }, CAPTURE, vi.fn())
    expect(da3.checkpoint).toBe('large')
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
})
