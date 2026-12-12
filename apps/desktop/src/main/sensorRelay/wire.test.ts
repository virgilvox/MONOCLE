import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { decodePng16, encodePng16 } from './png16'
import { encodeColour, encodeFrame, encodeMessage, WireDecoder, WireError } from './wire'

const meta = {
  name: 'Simulated',
  uri: 'fake://depth',
  width: 4,
  height: 3,
  k: [
    [1, 0, 2],
    [0, 1, 1.5],
    [0, 0, 1],
  ],
}

function frame(index: number, width = 4, height = 3) {
  const depth = Uint16Array.from({ length: width * height }, (_, i) => 600 + index * 10 + i)
  return {
    index,
    deviceTimeUs: index * 33_333,
    hostTime: 1_765_400_000.25 + index / 30,
    width,
    height,
    depth,
  }
}

describe('sensor wire decoder', () => {
  it('reads meta, frames and a failure in order', () => {
    const stream = Buffer.concat([
      encodeMessage('META', Buffer.from(JSON.stringify(meta))),
      encodeFrame(frame(0)),
      encodeFrame(frame(1)),
      encodeMessage('FAIL', Buffer.from(JSON.stringify({ message: 'unplugged' }))),
    ])
    const out = new WireDecoder().push(stream)
    expect(out.map((m) => m.kind)).toEqual(['meta', 'frame', 'frame', 'fail'])
    expect(out[0]).toEqual({ kind: 'meta', meta })
    const second = out[2]
    if (second?.kind !== 'frame') throw new Error('expected a frame')
    expect(second.frame).toMatchObject({ index: 1, deviceTimeUs: 33_333, width: 4, height: 3 })
    expect(second.frame.hostTime).toBeCloseTo(1_765_400_000.25 + 1 / 30, 6)
    expect(Array.from(second.frame.depth)).toEqual(Array.from(frame(1).depth))
    expect(out[3]).toEqual({ kind: 'fail', message: 'unplugged' })
  })

  it('reassembles messages split at any byte, including odd offsets', () => {
    const stream = Buffer.concat([
      encodeMessage('META', Buffer.from(JSON.stringify(meta))),
      encodeFrame(frame(7, 31, 17)),
    ])
    for (const size of [1, 3, 7, 64, 1000]) {
      const decoder = new WireDecoder()
      const out = []
      for (let at = 0; at < stream.length; at += size) {
        out.push(...decoder.push(stream.subarray(at, at + size)))
      }
      expect(out.map((m) => m.kind)).toEqual(['meta', 'frame'])
      const f = out[1]
      if (f?.kind !== 'frame') throw new Error('expected a frame')
      expect(Array.from(f.frame.depth)).toEqual(Array.from(frame(7, 31, 17).depth))
      // The frame owns an aligned buffer it can transfer.
      expect(f.frame.depth.byteOffset).toBe(0)
      expect(f.frame.depth.buffer.byteLength).toBe(31 * 17 * 2)
      expect(decoder.pending).toBe(0)
    }
  })

  it('reads a colour image, keeping its bytes as they were', () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9])
    const out = new WireDecoder().push(
      Buffer.concat([
        encodeColour(4, { type: 'image/jpeg', width: 4, height: 3, data: jpeg }),
        encodeColour(5, { type: 'image/png', width: 4, height: 3, data: png }),
      ]),
    )
    expect(out).toEqual([
      { kind: 'colour', index: 4, colour: { type: 'image/jpeg', width: 4, height: 3, data: jpeg } },
      { kind: 'colour', index: 5, colour: { type: 'image/png', width: 4, height: 3, data: png } },
    ])
    const gif = Uint8Array.from(Buffer.from('GIF89a'))
    expect(() =>
      new WireDecoder().push(
        encodeColour(6, { type: 'image/png', width: 1, height: 1, data: gif }),
      ),
    ).toThrow(/neither a JPEG nor a PNG/)
  })

  it('rejects a corrupt stream', () => {
    expect(() => new WireDecoder().push(encodeMessage('META', Buffer.from('{}')))).toThrow(
      WireError,
    )
    const bad = Buffer.from('JUNK\x00\x00\x00\x00', 'latin1')
    expect(() => new WireDecoder().push(bad)).toThrow(/unknown message kind/)
    const huge = Buffer.alloc(8)
    huge.write('DPTH', 0, 'latin1')
    huge.writeUInt32LE(0xffffffff, 4)
    expect(() => new WireDecoder().push(huge)).toThrow(/too large/)
    const short = encodeFrame(frame(0))
    short.writeUInt32LE(short.readUInt32LE(4) - 2, 4)
    expect(() => new WireDecoder().push(short.subarray(0, short.length - 2))).toThrow(
      /bytes for 4x3/,
    )
  })
})

describe('16-bit PNG', () => {
  it('round-trips depth bit for bit, including 0 and 65535', async () => {
    const width = 37
    const height = 23
    const data = new Uint16Array(width * height)
    for (let i = 0; i < data.length; i++) data[i] = (i * 2654435761) % 65536
    data[0] = 0
    data[1] = 65535
    const back = decodePng16(await encodePng16({ width, height, data }))
    expect(back.width).toBe(width)
    expect(back.height).toBe(height)
    expect(Buffer.from(back.data.buffer).equals(Buffer.from(data.buffer))).toBe(true)
  })

  it('compresses smooth depth well', async () => {
    const width = 640
    const height = 480
    const data = new Uint16Array(width * height)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++)
        data[y * width + x] = 700 + Math.round(y * 0.8 + 30 * Math.sin(x / 50))
    }
    const png = await encodePng16({ width, height, data })
    expect(png.length).toBeLessThan(data.byteLength / 4)
    expect(Array.from(decodePng16(png).data.subarray(0, 50))).toEqual(
      Array.from(data.subarray(0, 50)),
    )
  })

  it('reads every PNG filter type', async () => {
    // Hand-built rows using filters 0..4 over the same two-pixel image rows.
    const width = 2
    const rows = [
      [1000, 2000],
      [1010, 2020],
      [1030, 2010],
      [990, 1990],
      [1500, 500],
    ]
    const height = rows.length
    const be = rows.map((r) => {
      const b = Buffer.alloc(4)
      b.writeUInt16BE(r[0]!, 0)
      b.writeUInt16BE(r[1]!, 2)
      return b
    })
    const filtered: Buffer[] = []
    for (let y = 0; y < height; y++) {
      const type = y // 0 none, 1 sub, 2 up, 3 average, 4 paeth
      const cur = be[y]!
      const up = y ? be[y - 1]! : Buffer.alloc(4)
      const out = Buffer.alloc(5)
      out[0] = type
      for (let i = 0; i < 4; i++) {
        const left = i >= 2 ? cur[i - 2]! : 0
        const corner = i >= 2 ? up[i - 2]! : 0
        const above = up[i]!
        const predictor = [0, left, above, (left + above) >> 1, paeth(left, above, corner)][type]!
        out[1 + i] = (cur[i]! - predictor) & 0xff
      }
      filtered.push(out)
    }
    const png = rebuildIdat(
      await encodePng16({ width, height, data: new Uint16Array(width * height) }),
      Buffer.concat(filtered),
    )
    expect(Array.from(decodePng16(png).data)).toEqual(rows.flat())
  })
})

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

/** Swap a PNG's image data for `raw` (filtered rows), keeping its header. */
function rebuildIdat(png: Buffer, raw: Buffer): Buffer {
  const ihdrEnd = 8 + 12 + 13
  const body = deflateSync(raw)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write('IDAT', 4, 'latin1')
  // The decoder does not check CRCs, so a zero CRC is fine for this test.
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])
  return Buffer.concat([png.subarray(0, ihdrEnd), head, body, Buffer.alloc(4), iend])
}
