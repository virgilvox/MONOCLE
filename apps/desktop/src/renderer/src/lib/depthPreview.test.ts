import type { DepthPreviewFrame } from '@monoclejs/protocol'
import { describe, expect, it } from 'vitest'
import { decodeDepth, metres, paintDepth, rangeAdvice } from './depthPreview'

function frame(values: number[], overrides: Partial<DepthPreviewFrame> = {}): DepthPreviewFrame {
  const bytes = new Uint8Array(values.length * 2)
  const view = new DataView(bytes.buffer)
  values.forEach((mm, i) => view.setUint16(i * 2, mm, true))
  return {
    width: values.length,
    height: 1,
    depthMm: btoa(String.fromCharCode(...bytes)),
    validShare: 0.9,
    nearMm: 800,
    medianMm: 1200,
    index: 1,
    hostTime: 1,
    ...overrides,
  }
}

describe('decodeDepth', () => {
  it('reads little-endian millimetres', () => {
    expect(Array.from(decodeDepth(frame([0, 650, 4000, 65535])))).toEqual([0, 650, 4000, 65535])
  })

  it('refuses a preview whose size does not match', () => {
    expect(() => decodeDepth({ ...frame([1, 2]), width: 3 })).toThrow(/size/)
  })
})

describe('paintDepth', () => {
  it('draws near brighter than far and leaves no reading dark', () => {
    const pixels = new Uint8ClampedArray(12)
    paintDepth(Uint16Array.from([700, 3500, 0]), pixels)
    expect(pixels[0]!).toBeGreaterThan(pixels[4]!)
    expect(Array.from(pixels.slice(8, 12))).toEqual([14, 15, 18, 255])
    expect(pixels[3]).toBe(255)
  })
})

describe('rangeAdvice', () => {
  it('is quiet for a scannable view', () => {
    expect(rangeAdvice(frame([1000]))).toBeNull()
  })

  it('says when nothing reads, something is too close, or it is all far', () => {
    expect(rangeAdvice(frame([0], { validShare: 0, nearMm: null, medianMm: null }))).toMatch(
      /Nothing is in range/,
    )
    expect(rangeAdvice(frame([620], { nearMm: 620 }))).toMatch(/near limit/)
    expect(rangeAdvice(frame([900], { validShare: 0.2 }))).toMatch(/no reading/)
    expect(rangeAdvice(frame([5000], { nearMm: 4200, medianMm: 5000 }))).toMatch(/far away/)
  })
})

describe('metres', () => {
  it('reads like a tape measure', () => {
    expect(metres(1234)).toBe('1.23 m')
  })
})
