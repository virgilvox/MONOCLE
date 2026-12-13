import { describe, expect, it } from 'vitest'
import { coerceOutput, coerceSplat } from './outputs'

describe('coerceOutput', () => {
  it('passes rich outputs through only on Depth Anything 3', () => {
    expect(coerceOutput('depth-anything-3', 'pointCloud')).toBe('pointCloud')
    expect(coerceOutput('depth-anything-3', 'colmap')).toBe('colmap')
    expect(coerceOutput('depth-anything-3', 'mesh')).toBe('mesh')
    expect(coerceOutput('depth-anything-v2-walk', 'pointCloud')).toBe('mesh')
    expect(coerceOutput('synthetic', 'pointCloud')).toBe('mesh')
  })

  it('makes a splat with any Depth Anything 3 size', () => {
    expect(coerceOutput('depth-anything-3', 'gaussian')).toBe('gaussian')
    expect(coerceOutput('photogrammetry', 'gaussian')).toBe('mesh')
  })
})

describe('coerceSplat', () => {
  it('asks for a learned splat only with the Giant checkpoint', () => {
    expect(coerceSplat('learned', 'giant')).toBe('learned')
    expect(coerceSplat('learned', 'base')).toBe('auto')
    expect(coerceSplat('quick', 'giant')).toBe('quick')
    expect(coerceSplat('auto', 'large')).toBe('auto')
  })
})
