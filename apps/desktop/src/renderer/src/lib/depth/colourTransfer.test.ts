import { describe, expect, it } from 'vitest'
import { MAX_DISTANCE, withColourFrom } from './colourTransfer'

const live = {
  positions: new Float32Array([0, 0, 0, 0.1, 0, 0]),
  indices: new Uint32Array([]),
  colors: new Uint8Array([255, 0, 0, 0, 0, 255]),
}

describe('withColourFrom', () => {
  it('gives each rebuilt vertex the colour of the nearest live vertex', () => {
    const rebuilt = {
      positions: new Float32Array([0.004, 0, 0, 0.097, 0.002, 0, 0.05 + MAX_DISTANCE * 2, 0.5, 0]),
      indices: new Uint32Array([0, 1, 2]),
    }
    const out = withColourFrom(rebuilt, live)
    expect(Array.from(out.colors!)).toEqual([255, 0, 0, 0, 0, 255, 128, 128, 128])
    expect(out.indices).toBe(rebuilt.indices)
  })

  it('leaves a mesh with its own colour, or when the live one has none', () => {
    const coloured = { ...live, colors: new Uint8Array(6) }
    expect(withColourFrom(coloured, live)).toBe(coloured)
    const grey = { positions: live.positions, indices: live.indices }
    expect(withColourFrom(grey, grey)).toBe(grey)
  })
})
