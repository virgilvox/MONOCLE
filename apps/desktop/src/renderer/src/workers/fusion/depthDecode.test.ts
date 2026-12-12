import { describe, expect, it } from 'vitest'
import { depthDecoder } from './depthDecode'

/**
 * A 16-bit greyscale PNG, row `y` filtered with type `y % 5`, so every
 * filter the decoder undoes is used. The decoder skips CRCs, so none are written.
 */
async function png16(width: number, height: number, data: Uint16Array): Promise<Uint8Array> {
  const stride = width * 2
  const rows = new Uint8Array(height * (stride + 1))
  let above = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const row = new Uint8Array(stride)
    for (let x = 0; x < width; x++) {
      row[x * 2] = data[y * width + x]! >> 8
      row[x * 2 + 1] = data[y * width + x]! & 0xff
    }
    const type = y % 5
    rows[y * (stride + 1)] = type
    for (let i = 0; i < stride; i++) {
      const left = i >= 2 ? row[i - 2]! : 0
      const up = above[i]!
      const corner = i >= 2 ? above[i - 2]! : 0
      const predictor = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][type]!
      rows[y * (stride + 1) + 1 + i] = (row[i]! - predictor) & 0xff
    }
    above = row
  }
  const compressed = new Uint8Array(
    await new Response(
      new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate')),
    ).arrayBuffer(),
  )
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header[8] = 16
  return concat([
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk('IHDR', header),
    chunk('IDAT', compressed),
    chunk('IEND', new Uint8Array(0)),
  ])
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length)
  new DataView(out.buffer).setUint32(0, body.length)
  out.set(
    [...type].map((c) => c.charCodeAt(0)),
    4,
  )
  out.set(body, 8)
  return out
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)]
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

describe('depthDecoder', () => {
  it('reads every row filter back bit for bit', async () => {
    const width = 37
    const height = 11
    const data = Uint16Array.from({ length: width * height }, (_, i) => (i * 2971 + 300) % 65536)
    const back = await depthDecoder()(await png16(width, height, data))
    expect([back.width, back.height]).toEqual([width, height])
    expect(Array.from(back.data)).toEqual(Array.from(data))
  })

  it('refuses what is not a 16-bit greyscale PNG', async () => {
    await expect(depthDecoder()(Uint8Array.of(1, 2, 3))).rejects.toThrow(/not a PNG/)
  })
})
