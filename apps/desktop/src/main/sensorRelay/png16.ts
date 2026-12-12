/**
 * 16-bit greyscale PNG, the format depth recordings use (as Stray Scanner
 * and the TUM benchmark do): lossless, read by Pillow, OpenCV and Open3D.
 *
 * The encoder writes what the recorder needs and nothing more: one IDAT,
 * the Up filter on every row (depth is smooth down a column, so it
 * compresses about twice as well as no filter), and zlib at a low level.
 * Compression runs on libuv's thread pool: the recorder shares its event
 * loop with the pipe from the sensor, and a synchronous deflate (11 ms of
 * a 33 ms frame) left the pipe undrained long enough that the sensor fell
 * behind. Decoding is shared with the fusion worker (shared/png16Read.ts).
 */

import { promisify } from 'node:util'
import { deflate, inflateSync } from 'node:zlib'
import { decodePng16With, type Gray16 } from '../../shared/png16Read'

export type { Gray16 }

const deflateAsync = promisify(deflate)

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const FILTER_UP = 2

export async function encodePng16(image: Gray16, level = 1): Promise<Buffer> {
  const { width, height, data } = image
  if (data.length !== width * height)
    throw new Error(`${data.length} values for ${width}x${height}`)
  const stride = width * 2
  // PNG samples are big-endian; every platform the app runs on is little-endian.
  const be = Buffer.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)).swap16()
  // Up filter: each byte minus the byte above it (the first row is unchanged).
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1)
    const from = y * stride
    raw[at] = FILTER_UP
    if (y === 0) {
      be.copy(raw, at + 1, 0, stride)
      continue
    }
    for (let i = 0; i < stride; i++)
      raw[at + 1 + i] = (be[from + i]! - be[from - stride + i]!) & 0xff
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 16 // bit depth
  header[9] = 0 // greyscale
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', await deflateAsync(raw, { level })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

export function decodePng16(png: Uint8Array): Gray16 {
  return decodePng16With(png, (bytes) => inflateSync(bytes))
}

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length, 0)
  head.write(type, 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0)
  return Buffer.concat([head, body, crc])
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
