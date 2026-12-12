import {
  DEFAULT_TRACK_GATE,
  type HandheldFrame,
  type Mat4,
  type TrackOutcome,
} from '@monoclejs/fusion'
import { describe, expect, it } from 'vitest'
import { FLAT_CONDITIONING, TrackingWatch, WINDOW } from './trackingWatch'

const POSE: Mat4 = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

function frame(
  status: HandheldFrame['status'],
  options: { fused?: boolean; relocalised?: boolean; outcome?: Partial<TrackOutcome> } = {},
): HandheldFrame {
  const placed = status !== 'failed' && status !== 'lost'
  // The first frame is always fused; after it, good frames are unless settling.
  const fused = options.fused ?? (status === 'good' || status === 'first')
  return {
    index: 0,
    pose: placed ? POSE : null,
    status,
    fused,
    relocalised: options.relocalised ?? false,
    outcome:
      status === 'first'
        ? null
        : {
            pose: POSE,
            status: status === 'lost' ? 'failed' : status,
            fused,
            inlierShare: 0.8,
            freeShare: 0,
            rms: 0.001,
            jump: 0.002,
            jumpAngle: 0.002,
            conditioning: 40,
            residuals: 20_000,
            depthPixels: 25_000,
            iterations: 4,
            eigenvalues: [1, 1, 1, 1, 1, 1],
            ...options.outcome,
          },
  }
}

function fill(watch: TrackingWatch, make: () => HandheldFrame, count = WINDOW, lost = false): void {
  for (let i = 0; i < count; i++) watch.add(make(), lost, i * 33, 7)
}

describe('TrackingWatch', () => {
  it('counts what the scan did', () => {
    const watch = new TrackingWatch()
    watch.add(frame('first'), false, 0, 5)
    watch.add(frame('good'), false, 33, 7)
    watch.add(frame('poor', { fused: false }), false, 66, 7)
    watch.add(frame('failed'), false, 100, 7)
    const status = watch.status('tracking', 3)
    expect(status).toMatchObject({ frames: 4, fused: 2, unplaced: 1, relocalised: 0, skipped: 3 })
    expect(status.advice).toBe('none')
    expect(status.error).toBeNull()
  })

  it('measures the rate and cost over the last second', () => {
    const watch = new TrackingWatch()
    // 31 frames over the first second, then one more 1.5 s later.
    for (let i = 0; i <= 30; i++) watch.add(frame('good'), false, (i * 1000) / 30, 6)
    expect(watch.status('tracking', 0).fps).toBeCloseTo(30, 0)
    expect(watch.status('tracking', 0).trackMs).toBe(6)
    watch.add(frame('good'), false, 2500, 10)
    // Only the last frame is within a second of itself.
    expect(watch.status('tracking', 0)).toMatchObject({ fps: 0, trackMs: 10 })
  })

  it('advises nothing while tracking goes well', () => {
    const watch = new TrackingWatch()
    fill(watch, () => frame('good'))
    expect(watch.advice()).toBe('none')
  })

  it('says when the view holds too little shape', () => {
    const watch = new TrackingWatch()
    fill(watch, () => frame('good', { outcome: { conditioning: FLAT_CONDITIONING / 2 } }))
    expect(watch.advice()).toBe('flat')
  })

  it('says when little of the view is in the volume', () => {
    const watch = new TrackingWatch()
    fill(watch, () =>
      frame('failed', { outcome: { residuals: DEFAULT_TRACK_GATE.minResiduals / 2 } }),
    )
    expect(watch.advice()).toBe('range')
  })

  it('says when the camera moves faster than tracking follows', () => {
    const watch = new TrackingWatch()
    fill(watch, () => frame('failed', { outcome: { jump: DEFAULT_TRACK_GATE.maxJump * 1.2 } }))
    expect(watch.advice()).toBe('fast')
  })

  it('reads only the last few frames', () => {
    const watch = new TrackingWatch()
    fill(watch, () => frame('good', { outcome: { conditioning: 0.1 } }))
    fill(watch, () => frame('good'))
    expect(watch.advice()).toBe('none')
  })

  it('is lost when the session is, and settles after being found again', () => {
    const watch = new TrackingWatch()
    fill(watch, () => frame('failed'), 5, true)
    expect(watch.running).toBe('lost')
    expect(watch.advice()).toBe('lost')
    watch.add(frame('good', { relocalised: true, fused: false }), false, 500, 7)
    expect(watch.running).toBe('settling')
    watch.add(frame('good', { fused: false }), false, 533, 7)
    expect(watch.running).toBe('settling')
    watch.add(frame('good', { fused: true }), false, 566, 7)
    expect(watch.running).toBe('tracking')
  })

  it('says whether most of the last second was tracked with colour', () => {
    const watch = new TrackingWatch()
    for (let i = 0; i < 10; i++) watch.add(frame('good'), false, i * 33, 7, i >= 4)
    expect(watch.status('tracking', 0).colour).toBe(true)
    for (let i = 10; i < 20; i++) watch.add(frame('good'), false, i * 33, 7, false)
    expect(watch.status('tracking', 0).colour).toBe(false)
  })

  it('gives no advice once the scan has stopped', () => {
    const watch = new TrackingWatch()
    fill(watch, () => frame('failed'), 5, true)
    expect(watch.status('stopped', 0).advice).toBe('none')
    expect(watch.status('failed', 0, 'device lost')).toMatchObject({
      advice: 'none',
      error: 'device lost',
    })
  })
})
