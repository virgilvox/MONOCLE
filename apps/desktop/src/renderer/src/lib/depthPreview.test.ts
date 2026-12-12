import { describe, expect, it } from 'vitest'
import { SENSOR_FAR_MM, SENSOR_NEAR_MM, paintDepth } from './depthPreview'

describe('paintDepth', () => {
  it('draws near brighter than far and leaves no reading dark', () => {
    const pixels = new Uint8ClampedArray(12)
    paintDepth(Uint16Array.from([700, 3500, 0]), pixels)
    expect(pixels[0]!).toBeGreaterThan(pixels[4]!)
    expect(Array.from(pixels.slice(8, 12))).toEqual([14, 15, 18, 255])
    expect(pixels[3]).toBe(255)
  })

  it('holds the same colour past either end of the range', () => {
    const pixels = new Uint8ClampedArray(16)
    paintDepth(Uint16Array.from([1, SENSOR_NEAR_MM, SENSOR_FAR_MM, 60_000]), pixels)
    expect(Array.from(pixels.slice(0, 4))).toEqual(Array.from(pixels.slice(4, 8)))
    expect(Array.from(pixels.slice(8, 12))).toEqual(Array.from(pixels.slice(12, 16)))
  })
})
