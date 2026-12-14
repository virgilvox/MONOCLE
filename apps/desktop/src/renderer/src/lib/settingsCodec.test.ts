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
  cameraRotation: 90,
  handheldPreset: 'room',
  liveEnabled: true,
  cameraDeviceId: 'abc123',
  refinePoses: false,
  splat: 'quick',
  photogrammetry: { engine: 'colmap', detail: 'full', depth: 'da2' },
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

  it('drops photogrammetry options with a field it does not know', () => {
    const raw = JSON.stringify({
      version: SETTINGS_VERSION,
      photogrammetry: { engine: 'meshroom', detail: 'full', depth: 'da2' },
      splat: 'fancy',
    })
    const back = decodeSettings(raw)
    expect(back.photogrammetry).toBeUndefined()
    expect(back.splat).toBeUndefined()
  })

  it('reads a version 1 save without its markerless choice, now on by default', () => {
    const old = JSON.stringify({ ...FULL, version: 1, markerless: false })
    const back = decodeSettings(old)
    expect(back.markerless).toBeUndefined()
    expect(back.scanner).toBe('ciclop')
    // A choice made under version 2 is kept.
    expect(decodeSettings(encodeSettings({ ...FULL, markerless: false })).markerless).toBe(false)
  })

  it('keeps a quarter-turn camera rotation and drops an odd one', () => {
    expect(decodeSettings(encodeSettings({ ...FULL, cameraRotation: 270 })).cameraRotation).toBe(
      270,
    )
    const odd = JSON.stringify({ ...FULL, version: 2, cameraRotation: 45 })
    expect(decodeSettings(odd).cameraRotation).toBeUndefined()
  })
})
