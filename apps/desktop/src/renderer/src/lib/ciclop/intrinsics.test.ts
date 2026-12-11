import { describe, expect, it } from 'vitest'
import { ciclopIntrinsics } from './intrinsics'

describe('ciclopIntrinsics', () => {
  it('gives a stock Ciclop camera at its own size and at a lower mode', () => {
    expect(ciclopIntrinsics(960, 1280, null)).toEqual({
      fx: 1430,
      fy: 1430,
      cx: 480,
      cy: 620,
      width: 960,
      height: 1280,
    })
    expect(ciclopIntrinsics(480, 640, null).fx).toBe(715)
  })

  it('uses a calibration, scaled to the capture', () => {
    const calibration = {
      camera: { fx: 1400, fy: 1400, cx: 470, cy: 630, width: 960, height: 1280, distortion: [] },
    } as never
    expect(ciclopIntrinsics(960, 1280, calibration).fx).toBe(1400)
    const half = ciclopIntrinsics(480, 640, calibration)
    expect([half.fx, half.cx, half.cy]).toEqual([700, 235, 315])
  })
})
