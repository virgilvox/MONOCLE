import { describe, expect, it } from 'vitest'
import { aspectOf } from './aspect'

describe('aspectOf', () => {
  it('is width over height', () => {
    expect(aspectOf({ clientWidth: 1600, clientHeight: 900 })).toBeCloseTo(16 / 9)
  })

  it('reads a host with no height yet as square', () => {
    expect(aspectOf({ clientWidth: 800, clientHeight: 0 })).toBe(1)
  })
})
