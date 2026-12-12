import { describe, expect, it } from 'vitest'
import { encodePly } from './ply'

function parse(bytes: Uint8Array) {
  const end = new TextDecoder().decode(bytes).indexOf('end_header\n') + 'end_header\n'.length
  const header = new TextDecoder().decode(bytes.subarray(0, end))
  const vertices = Number(/element vertex (\d+)/.exec(header)![1])
  const faces = Number(/element face (\d+)/.exec(header)![1])
  const view = new DataView(bytes.buffer, bytes.byteOffset)
  const positions: number[] = []
  for (let i = 0; i < vertices * 3; i++) positions.push(view.getFloat32(end + i * 4, true))
  const triangles: number[][] = []
  let at = end + vertices * 12
  for (let f = 0; f < faces; f++) {
    const n = view.getUint8(at)
    triangles.push([1, 2, 3].slice(0, n).map((c) => view.getInt32(at + 1 + (c - 1) * 4, true)))
    at += 1 + n * 4
  }
  return { header, positions, triangles, length: at }
}

/** One triangle, its second vertex at x = 1. */
const TRIANGLE = {
  positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  indices: Uint32Array.from([0, 1, 2]),
}

describe('encodePly', () => {
  it('writes the vertices and triangles back as they were', () => {
    const mesh = {
      positions: Float32Array.from([0, 0, 0, 0.01, 0, 0, 0, 0.02, 0.5, -1, 2, 3]),
      indices: Uint32Array.from([0, 1, 2, 2, 1, 3]),
    }
    const bytes = encodePly(mesh)
    const read = parse(bytes)
    expect(read.header).toContain('format binary_little_endian 1.0')
    expect(read.positions).toEqual(Array.from(mesh.positions))
    expect(read.triangles).toEqual([
      [0, 1, 2],
      [2, 1, 3],
    ])
    expect(read.length).toBe(bytes.length)
  })

  it('writes an empty mesh as a valid file', () => {
    const read = parse(encodePly({ positions: new Float32Array(0), indices: new Uint32Array(0) }))
    expect(read.positions).toEqual([])
    expect(read.triangles).toEqual([])
  })

  it('writes a colour after each vertex when the mesh has them', () => {
    const colors = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255])
    const bytes = encodePly({ ...TRIANGLE, colors })
    const text = new TextDecoder().decode(bytes)
    expect(text).toContain('property uchar red\nproperty uchar green\nproperty uchar blue\n')
    const body = bytes.length - (text.indexOf('end_header\n') + 'end_header\n'.length)
    expect(body).toBe(3 * 15 + 13)
    const start = bytes.length - body
    const view = new DataView(bytes.buffer, start)
    expect(view.getFloat32(15, true)).toBe(1)
    expect(Array.from(bytes.subarray(start + 12, start + 15))).toEqual([255, 0, 0])
    expect(Array.from(bytes.subarray(start + 42, start + 45))).toEqual([0, 0, 255])
    expect(() => encodePly({ ...TRIANGLE, colors: new Uint8Array(4) })).toThrow(/colour values/)
  })

  it('refuses a triangle that names a missing vertex', () => {
    const mesh = { positions: new Float32Array(6), indices: Uint32Array.from([0, 1, 2]) }
    expect(() => encodePly(mesh)).toThrow(/vertex 2 of 2/)
  })
})
