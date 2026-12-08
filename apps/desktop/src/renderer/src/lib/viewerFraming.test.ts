import { describe, expect, it } from 'vitest'
import { meshMaterialColors, shouldReframe } from './viewerFraming'

describe('shouldReframe', () => {
  it('frames a finished result on every load', () => {
    expect(shouldReframe({ keepView: false, framedThisSession: true })).toBe(true)
    expect(shouldReframe({ keepView: false, framedThisSession: false })).toBe(true)
  })

  it('frames a live mesh once, then leaves the camera where the user put it', () => {
    expect(shouldReframe({ keepView: true, framedThisSession: false })).toBe(true)
    expect(shouldReframe({ keepView: true, framedThisSession: true })).toBe(false)
  })
})

describe('meshMaterialColors', () => {
  it('uses vertex colors on a white base when the geometry has them', () => {
    expect(meshMaterialColors(true, 0x8899aa)).toEqual({ color: 0xffffff, vertexColors: true })
  })

  it('falls back to the neutral viewport color otherwise', () => {
    expect(meshMaterialColors(false, 0x8899aa)).toEqual({ color: 0x8899aa, vertexColors: false })
  })
})
