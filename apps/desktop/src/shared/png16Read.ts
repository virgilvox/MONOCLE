/**
 * Reading 16-bit greyscale PNG, the format of depth recordings, without
 * Node: the chunks and the row filters here, the inflate step passed in.
 * Main inflates with zlib (main/sensorRelay/png16.ts); the fusion worker,
 * which reads recorded frames back for a rebuild, with the browser's
 * DecompressionStream. Any non-interlaced 16-bit greyscale PNG reads, so
 * recordings from other tools (Pillow, OpenCV) do too.
 */

export interface Gray16 {
  width: number
  height: number
  data: Uint16Array
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** A PNG's size and its image data still compressed. */
export interface Png16Parts {
  width: number
  height: number
  compressed: Uint8Array
}

export function readPng16Parts(png: Uint8Array): Png16Parts {
  if (png.length < 8 || SIGNATURE.some((byte, i) => png[i] !== byte)) throw new Error('not a PNG')
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  let offset = 8
  let width = 0
  let height = 0
  const idat: Uint8Array[] = []
  while (offset + 8 <= png.length) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8))
    const body = png.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = view.getUint32(offset + 8)
      height = view.getUint32(offset + 12)
      if (body[8] !== 16 || body[9] !== 0) throw new Error('not a 16-bit greyscale PNG')
      if (body[12] !== 0) throw new Error('interlaced PNGs are not supported')
    } else if (type === 'IDAT') {
      idat.push(body)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + length
  }
  return { width, height, compressed: concat(idat) }
}

/** The samples from the inflated image data: undo each row's filter, read big-endian. */
export function unfilterPng16(raw: Uint8Array, width: number, height: number): Uint16Array {
  const stride = width * 2
  if (raw.length !== height * (stride + 1)) throw new Error('PNG image data is the wrong size')
  const data = new Uint16Array(width * height)
  let previous = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1)
    const row = raw.slice(at + 1, at + 1 + stride)
    unfilter(raw[at]!, row, previous, 2)
    for (let x = 0; x < width; x++) data[y * width + x] = (row[x * 2]! << 8) | row[x * 2 + 1]!
    previous = row
  }
  return data
}

/** Decode with a synchronous inflate (zlib format, as PNG stores it). */
export function decodePng16With(
  png: Uint8Array,
  inflate: (bytes: Uint8Array) => Uint8Array,
): Gray16 {
  const { width, height, compressed } = readPng16Parts(png)
  return { width, height, data: unfilterPng16(inflate(compressed), width, height) }
}

/** Decode with an asynchronous inflate, such as a DecompressionStream. */
export async function decodePng16Async(
  png: Uint8Array,
  inflate: (bytes: Uint8Array) => Promise<Uint8Array>,
): Promise<Gray16> {
  const { width, height, compressed } = readPng16Parts(png)
  return { width, height, data: unfilterPng16(await inflate(compressed), width, height) }
}

/** One loop per filter type: this runs on every recorded frame of a rebuild. */
function unfilter(type: number, row: Uint8Array, above: Uint8Array, bpp: number): void {
  const n = row.length
  switch (type) {
    case 0:
      return
    case 1:
      for (let i = bpp; i < n; i++) row[i] = (row[i]! + row[i - bpp]!) & 0xff
      return
    case 2:
      for (let i = 0; i < n; i++) row[i] = (row[i]! + above[i]!) & 0xff
      return
    case 3:
      for (let i = 0; i < n; i++) {
        const left = i >= bpp ? row[i - bpp]! : 0
        row[i] = (row[i]! + ((left + above[i]!) >> 1)) & 0xff
      }
      return
    case 4:
      for (let i = 0; i < n; i++) {
        const left = i >= bpp ? row[i - bpp]! : 0
        const corner = i >= bpp ? above[i - bpp]! : 0
        row[i] = (row[i]! + paeth(left, above[i]!, corner)) & 0xff
      }
      return
    default:
      throw new Error(`unknown PNG filter ${type}`)
  }
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}
