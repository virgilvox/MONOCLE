import { describe, expect, it } from 'vitest'
import {
  decodeSettings,
  encodeSettings,
  SETTINGS_VERSION,
  type SavedSettings,
} from './settingsCodec'

const FULL: SavedSettings = {
  setupDone: true,
  scanner: 'ciclop',
  ciclopMode: 'laser',
  depthMode: 'import',
  presetId: 'quick-depth',
  backendOverride: 'depth-anything-3',
  qualityOverride: 'high',
  colorOverride: false,
  checkpointOverride: 'large',
  device: 'mps',
  output: 'pointCloud',
  motion: 'object',
  depthModel: 'da2',
  markerless: true,
  handheldPreset: 'room',
  liveEnabled: true,
  cameraDeviceId: 'abc123',
}

describe('settings codec', () => {
  it('reads back everything it wrote', () => {
    expect(decodeSettings(encodeSettings(FULL))).toEqual(FULL)
  })

  it('keeps nulls that mean "follow the preset"', () => {
    const saved = { ...FULL, backendOverride: null, qualityOverride: null, colorOverride: null }
    const back = decodeSettings(encodeSettings(saved))
    expect(back.backendOverride).toBeNull()
    expect(back.qualityOverride).toBeNull()
    expect(back.colorOverride).toBeNull()
  })

  it('drops fields that are no longer offered or of the wrong type', () => {
    const raw = JSON.stringify({
      version: SETTINGS_VERSION,
      presetId: 'removed-preset',
      device: 'tpu',
      liveEnabled: 'yes',
      depthModel: 'da2',
    })
    expect(decodeSettings(raw)).toEqual({ depthModel: 'da2' })
  })

  it('ignores unreadable text, another version, and nothing at all', () => {
    expect(decodeSettings(null)).toEqual({})
    expect(decodeSettings('{not json')).toEqual({})
    expect(decodeSettings('[1,2]')).toEqual({})
    expect(decodeSettings(JSON.stringify({ ...FULL, version: SETTINGS_VERSION + 1 }))).toEqual({})
  })
})
