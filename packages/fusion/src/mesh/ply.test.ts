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

  it('refuses a triangle that names a missing vertex', () => {
    const mesh = { positions: new Float32Array(6), indices: Uint32Array.from([0, 1, 2]) }
    expect(() => encodePly(mesh)).toThrow(/vertex 2 of 2/)
  })
})
