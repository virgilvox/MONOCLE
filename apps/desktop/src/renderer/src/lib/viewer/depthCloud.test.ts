import { describe, expect, it } from 'vitest'
import { pointGrid } from './depthCloud'

describe('pointGrid', () => {
  it('lays size x size points over the -1..1 plane at z 0', () => {
    const { positions, uvs } = pointGrid(4)
    expect(positions).toHaveLength(4 * 4 * 3)
    expect(uvs).toHaveLength(4 * 4 * 2)
    for (let i = 2; i < positions.length; i += 3) expect(positions[i]).toBe(0)
  })

  it('maps the first image row to the top of the plane', () => {
    const { positions, uvs } = pointGrid(3)
    // First point: top left of the image, top left of the plane.
    expect(Array.from(positions.slice(0, 3))).toEqual([-1, 1, 0])
    expect(Array.from(uvs.slice(0, 2))).toEqual([0, 0])
    // Last point: bottom right.
    expect(Array.from(positions.slice(-3))).toEqual([1, -1, 0])
    expect(Array.from(uvs.slice(-2))).toEqual([1, 1])
    // The centre point sits at the origin, mid image.
    expect(Array.from(positions.slice(12, 15))).toEqual([0, 0, 0])
    expect(Array.from(uvs.slice(8, 10))).toEqual([0.5, 0.5])
  })

  it('runs along a row before moving down', () => {
    const { positions } = pointGrid(3)
    // The second point is one step right on the top row.
    expect(Array.from(positions.slice(3, 6))).toEqual([0, 1, 0])
  })
})
