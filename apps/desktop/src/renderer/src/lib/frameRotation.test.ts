import { describe, expect, it } from 'vitest'
import { applyTransform, rotatedSize, rotationTransform, type Rotation } from './frameRotation'

// A 4 x 2 frame; its corners after each clockwise turn.
const W = 4
const H = 2
function corner(rotation: Rotation, x: number, y: number): [number, number] {
  return applyTransform(rotationTransform(W, H, rotation), x, y)
}

describe('frame rotation', () => {
  it('swaps the size on a quarter turn', () => {
    expect(rotatedSize(1280, 960, 90)).toEqual({ width: 960, height: 1280 })
    expect(rotatedSize(1280, 960, 180)).toEqual({ width: 1280, height: 960 })
  })

  it('turns clockwise, as Horus turns the Ciclop camera (transpose then mirror)', () => {
    // The top-left corner goes to the top-right; the bottom-left to the top-left.
    expect(corner(90, 0, 0)).toEqual([H, 0])
    expect(corner(90, 0, H)).toEqual([0, 0])
    // Transpose then horizontal flip: (x, y) -> (H - y, x).
    expect(corner(90, 3, 1)).toEqual([H - 1, 3])
  })

  it('keeps every turned pixel inside the turned frame', () => {
    for (const rotation of [0, 90, 180, 270] as Rotation[]) {
      const size = rotatedSize(W, H, rotation)
      for (const [x, y] of [
        [0, 0],
        [W, 0],
        [0, H],
        [W, H],
      ] as const) {
        const [u, v] = corner(rotation, x, y)
        expect(u).toBeGreaterThanOrEqual(0)
        expect(v).toBeGreaterThanOrEqual(0)
        expect(u).toBeLessThanOrEqual(size.width)
        expect(v).toBeLessThanOrEqual(size.height)
      }
    }
  })
})
