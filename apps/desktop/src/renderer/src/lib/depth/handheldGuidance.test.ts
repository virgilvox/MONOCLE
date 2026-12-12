import { describe, expect, it } from 'vitest'
import type { HandheldStatus } from '../../workers/fusion/protocol'
import {
  adviceText,
  HANDHELD_PRESETS,
  outcomeLine,
  refiningLine,
  trackingLine,
} from './handheldGuidance'

function status(partial: Partial<HandheldStatus>): HandheldStatus {
  return {
    state: 'tracking',
    advice: 'none',
    frames: 0,
    fused: 0,
    unplaced: 0,
    relocalised: 0,
    skipped: 0,
    fps: 0,
    trackMs: 0,
    colour: false,
    error: null,
    ...partial,
  }
}

describe('hand-held scan wording', () => {
  it('describes every preset', () => {
    expect(HANDHELD_PRESETS.map((p) => p.value)).toEqual(['object', 'person', 'room'])
    for (const preset of HANDHELD_PRESETS) expect(preset.detail.length).toBeGreaterThan(20)
  })

  it('says how tracking is going, with what was fused', () => {
    expect(trackingLine(null).text).toBe('Not scanning.')
    expect(trackingLine(status({ state: 'starting' })).text).toMatch(/Hold the depth camera still/)
    expect(trackingLine(status({ fused: 1 })).text).toBe('Tracking. 1 frame fused.')
    expect(trackingLine(status({ fused: 1200 })).text).toMatch(/1,200 frames fused/)
    expect(trackingLine(status({ state: 'settling' })).tone).toBe('warn')
    expect(trackingLine(status({ state: 'lost' })).tone).toBe('error')
    expect(trackingLine(status({ state: 'stopped', fused: 3 })).text).toBe(
      'Stopped. 3 frames fused.',
    )
    const ended = trackingLine(
      status({ state: 'stopped', fused: 3, error: 'The depth camera stopped sending frames.' }),
    )
    expect(ended).toEqual({
      text: 'The depth camera stopped sending frames. 3 frames fused.',
      tone: 'warn',
    })
    expect(trackingLine(status({ state: 'failed', error: 'device lost' })).text).toBe(
      'Tracking stopped: device lost',
    )
  })

  it('advises for the preset being scanned, and stays quiet when all is well', () => {
    expect(adviceText('none', 'object')).toBeNull()
    expect(adviceText('lost', 'room')).toMatch(/already scanned/)
    expect(adviceText('fast', 'person')).toMatch(/Slow down/)
    expect(adviceText('range', 'object')).toMatch(/0.6 to 1 m/)
    expect(adviceText('range', 'room')).toMatch(/at least 0.6 m/)
    expect(adviceText('flat', 'room')).toMatch(/corner/)
    expect(adviceText('flat', 'object')).toMatch(/more of the subject/)
  })

  it('follows the rebuild, and says what the surface came from', () => {
    expect(refiningLine(null)).toBe('Reading the recorded frames.')
    expect(refiningLine({ done: 640, total: 2289 })).toBe(
      'Rebuilding the surface in detail: 640 of 2,289 frames.',
    )
    expect(outcomeLine(null)).toBeNull()
    expect(outcomeLine({ voxel: 0.0024, frames: 2289, note: null })).toBe(
      'Rebuilt at 2.4 mm detail from 2,289 frames.',
    )
    expect(outcomeLine({ voxel: 0.012, frames: 900, note: null })).toMatch(/at 12 mm/)
    expect(outcomeLine({ voxel: null, frames: 0, note: 'Kept the live one.' })).toBe(
      'Kept the live one.',
    )
    expect(outcomeLine({ voxel: null, frames: 0, note: null })).toBeNull()
  })
})
