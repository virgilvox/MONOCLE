/**
 * Reading the sensor helper's stdout: the TypeScript end of
 * `sidecar/monocle_sidecar/sensors/wire.py`.
 *
 * Each message is a 4-byte kind, a little-endian u32 payload length, then the
 * payload:
 *
 * - `META`: JSON describing the opened sensor (name, uri, width, height, k).
 * - `DPTH`: one depth frame: index u32, device time u64 (microseconds), host
 *   wall time f64 (seconds), width u32, height u32, then width * height u16
 *   millimetres, all little-endian.
 * - `COLR`: the colour image registered to the depth frame with the same
 *   index, sent just before it: index, width and height (u32), then the image
 *   file's bytes (JPEG or PNG).
 * - `FAIL`: JSON `{"message": ...}`; the helper exits after sending it.
 *
 * Stdout arrives in arbitrary chunks, so the decoder buffers until a whole
 * message is in.
 */

import type { DepthFrameMessage, EncodedImage, SensorMeta } from '../../shared/sensorRelay'

export type { DepthFrameMessage, EncodedImage, SensorMeta }

export type WireMessage =
  | { kind: 'meta'; meta: SensorMeta }
  | { kind: 'frame'; frame: DepthFrameMessage }
  | { kind: 'colour'; index: number; colour: EncodedImage }
  | { kind: 'fail'; message: string }

type Kind = 'META' | 'DPTH' | 'COLR' | 'FAIL'
const KINDS: readonly string[] = ['META', 'DPTH', 'COLR', 'FAIL'] satisfies Kind[]

export class WireError extends Error {}

const PREFIX_BYTES = 8
const FRAME_HEADER_BYTES = 28
const COLOUR_HEADER_BYTES = 12
/** Same cap as wire.py: a VGA frame is 614,400 bytes. */
export const MAX_PAYLOAD = 64 * 1024 * 1024

export class WireDecoder {
  private chunks: Buffer[] = []
  private buffered = 0

  /** Add a chunk of the stream; returns every message it completed. */
  push(chunk: Buffer): WireMessage[] {
    this.chunks.push(chunk)
    this.buffered += chunk.length
    const out: WireMessage[] = []
    for (;;) {
      if (this.buffered < PREFIX_BYTES) break
      const head = this.peek(PREFIX_BYTES)
      const kind = head.toString('latin1', 0, 4)
      const length = head.readUInt32LE(4)
      if (!KINDS.includes(kind)) {
        throw new WireError(`unknown message kind ${JSON.stringify(kind)}`)
      }
      if (length > MAX_PAYLOAD) throw new WireError(`message of ${length} bytes is too large`)
      if (this.buffered < PREFIX_BYTES + length) break
      const payload = this.take(PREFIX_BYTES + length).subarray(PREFIX_BYTES)
      out.push(decodeMessage(kind as Kind, payload))
    }
    return out
  }

  /** Bytes held that do not yet make a whole message. */
  get pending(): number {
    return this.buffered
  }

  private peek(bytes: number): Buffer {
    const first = this.chunks[0]
    if (first && first.length >= bytes) return first
    const all = Buffer.concat(this.chunks)
    this.chunks = [all]
    return all
  }

  private take(bytes: number): Buffer {
    const all = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks)
    const message = all.subarray(0, bytes)
    const rest = all.subarray(bytes)
    this.chunks = rest.length ? [rest] : []
    this.buffered = rest.length
    return message
  }
}

function decodeMessage(kind: Kind, payload: Buffer): WireMessage {
  if (kind === 'DPTH') return { kind: 'frame', frame: decodeFrame(payload) }
  if (kind === 'COLR') return { kind: 'colour', ...decodeColour(payload) }
  let value: unknown
  try {
    value = JSON.parse(payload.toString('utf8'))
  } catch {
    throw new WireError(`${kind} message is not JSON`)
  }
  if (kind === 'FAIL') {
    const message = (value as { message?: unknown })?.message
    return {
      kind: 'fail',
      message: typeof message === 'string' ? message : 'The depth sensor failed.',
    }
  }
  return { kind: 'meta', meta: checkMeta(value) }
}

export function decodeFrame(payload: Buffer): DepthFrameMessage {
  if (payload.length < FRAME_HEADER_BYTES)
    throw new WireError('depth message shorter than its header')
  const index = payload.readUInt32LE(0)
  const deviceTimeUs = Number(payload.readBigUInt64LE(4))
  const hostTime = payload.readDoubleLE(12)
  const width = payload.readUInt32LE(20)
  const height = payload.readUInt32LE(24)
  const pixels = payload.length - FRAME_HEADER_BYTES
  if (pixels !== width * height * 2) {
    throw new WireError(`depth message has ${pixels} bytes for ${width}x${height}`)
  }
  // Copy into a fresh, aligned buffer the frame owns (the payload is a view
  // into a larger chunk and may start at an odd byte).
  const depth = new Uint16Array(width * height)
  new Uint8Array(depth.buffer).set(payload.subarray(FRAME_HEADER_BYTES))
  return { index, deviceTimeUs, hostTime, width, height, depth }
}

export function decodeColour(payload: Buffer): { index: number; colour: EncodedImage } {
  if (payload.length < COLOUR_HEADER_BYTES) {
    throw new WireError('colour message shorter than its header')
  }
  const index = payload.readUInt32LE(0)
  const width = payload.readUInt32LE(4)
  const height = payload.readUInt32LE(8)
  // A copy the image owns, as for depth.
  const data = Uint8Array.from(payload.subarray(COLOUR_HEADER_BYTES))
  const type = imageType(data)
  if (!type) throw new WireError('colour message holds neither a JPEG nor a PNG')
  return { index, colour: { type, width, height, data } }
}

/** What an image file is, from its first bytes. */
function imageType(data: Uint8Array): EncodedImage['type'] | null {
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  return png.every((byte, i) => data[i] === byte) ? 'image/png' : null
}

function checkMeta(value: unknown): SensorMeta {
  const v = value as Partial<SensorMeta> | null
  const ok =
    v !== null &&
    typeof v === 'object' &&
    typeof v.name === 'string' &&
    typeof v.uri === 'string' &&
    Number.isInteger(v.width) &&
    Number.isInteger(v.height) &&
    Array.isArray(v.k) &&
    v.k.length === 3 &&
    v.k.every((row) => Array.isArray(row) && row.length === 3 && row.every(Number.isFinite))
  if (!ok) throw new WireError('META message does not describe a sensor')
  return v as SensorMeta
}

/** Encode a message the way wire.py does; for tests and the replay source. */
export function encodeMessage(kind: Kind, payload: Buffer): Buffer {
  const head = Buffer.alloc(PREFIX_BYTES)
  head.write(kind, 0, 'latin1')
  head.writeUInt32LE(payload.length, 4)
  return Buffer.concat([head, payload])
}

export function encodeFrame(
  frame: Omit<DepthFrameMessage, 'depth'> & { depth: Uint16Array },
): Buffer {
  const header = Buffer.alloc(FRAME_HEADER_BYTES)
  header.writeUInt32LE(frame.index, 0)
  header.writeBigUInt64LE(BigInt(Math.round(frame.deviceTimeUs)), 4)
  header.writeDoubleLE(frame.hostTime, 12)
  header.writeUInt32LE(frame.width, 20)
  header.writeUInt32LE(frame.height, 24)
  const pixels = Buffer.from(frame.depth.buffer, frame.depth.byteOffset, frame.depth.byteLength)
  return encodeMessage('DPTH', Buffer.concat([header, pixels]))
}

export function encodeColour(index: number, colour: EncodedImage): Buffer {
  const header = Buffer.alloc(COLOUR_HEADER_BYTES)
  header.writeUInt32LE(index, 0)
  header.writeUInt32LE(colour.width, 4)
  header.writeUInt32LE(colour.height, 8)
  return encodeMessage('COLR', Buffer.concat([header, colour.data]))
}
