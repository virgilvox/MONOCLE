import { describe, expect, it } from 'vitest'
import { findStripe, SCAN_STRIPE } from './stripe'

const W = 64
const H = 8

function frame(fill: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const [r, g, b] = fill(x, y)
      data.set([r, g, b, 255], (y * W + x) * 4)
    }
  }
  return data
}

// A gray room with a blue object, and a red line whose center is at `center(y)`.
const off = frame((x) => (x > 40 ? [20, 30, 200] : [80, 80, 80]))
function lit(center: (y: number) => number): Uint8ClampedArray {
  return frame((x, y) => {
    const [r, g, b] = x > 40 ? [20, 30, 200] : [80, 80, 80]
    const glow = 170 * Math.exp(-((x - center(y)) ** 2) / (2 * 1.2 ** 2))
    return [Math.min(255, r + glow), g, b]
  })
}

describe('findStripe', () => {
  it('places the line to a fraction of a pixel in every row', () => {
    const center = (y: number) => 20.3 + 0.25 * y
    const stripe = findStripe(lit(center), off, W, H)
    expect(stripe.v).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    stripe.u.forEach((u, i) => expect(u).toBeCloseTo(center(stripe.v[i]!), 1))
  })

  it('takes the color under the line from the laser-off frame', () => {
    const stripe = findStripe(
      lit(() => 50),
      off,
      W,
      H,
    )
    expect(stripe.rgb.slice(0, 3)).toEqual([20, 30, 200])
  })

  it('finds no line in a frame that only got a little brighter', () => {
    // Every pixel 20 redder: the difference is flat and under the threshold.
    const faint = frame((x) => (x > 40 ? [40, 30, 200] : [100, 80, 80]))
    expect(findStripe(faint, off, W, H, SCAN_STRIPE).u).toEqual([])
  })

  it('ignores a bright spot that is not red', () => {
    const flash = frame((x) => (x === 10 ? [80, 255, 255] : x > 40 ? [20, 30, 200] : [80, 80, 80]))
    expect(findStripe(flash, off, W, H).u).toEqual([])
  })
})
