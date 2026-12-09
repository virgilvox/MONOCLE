import { describe, expect, it } from 'vitest'
import { type FrameReading, judgeFrame } from './useKeyframeGate'

const steady: FrameReading = {
  sharp: true,
  motion: 2,
  hasKept: true,
  change: 10,
  objectInView: true,
}

describe('judgeFrame', () => {
  it('keeps the first sharp frame and then frames that changed enough', () => {
    expect(judgeFrame({ ...steady, hasKept: false, motion: Infinity }, 3.5, 42)).toEqual({
      accept: true,
      reason: 'first',
    })
    expect(judgeFrame(steady, 3.5, 42)).toEqual({ accept: true, reason: 'accepted' })
    expect(judgeFrame({ ...steady, change: 3 }, 3.5, 42)).toEqual({
      accept: false,
      reason: 'move-more',
    })
  })

  it('rejects blur before anything else, then fast motion', () => {
    expect(judgeFrame({ ...steady, sharp: false, motion: 99 }, 3.5, 42).reason).toBe('too-blurry')
    expect(judgeFrame({ ...steady, motion: 50 }, 3.5, 42).reason).toBe('hold-steady')
  })

  it('keeps nothing while the empty scene shows no object, not even a first frame', () => {
    const empty = { ...steady, hasKept: false, objectInView: false }
    expect(judgeFrame(empty, 0.45, 42)).toEqual({ accept: false, reason: 'no-object' })
  })

  it('uses the turned-object share as the floor when given one', () => {
    expect(judgeFrame({ ...steady, change: 0.4 }, 0.45, 42).accept).toBe(false)
    expect(judgeFrame({ ...steady, change: 0.5 }, 0.45, 42).accept).toBe(true)
  })
})
