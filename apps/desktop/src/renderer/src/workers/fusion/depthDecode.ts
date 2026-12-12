/**
 * A recorded depth frame (16-bit greyscale PNG) decoded in the fusion
 * worker, for the rebuild. The browser's DecompressionStream inflates; the
 * chunks and row filters are shared with main (shared/png16Read.ts).
 */

import { decodePng16Async, type Gray16 } from '../../../../shared/png16Read'

export type DepthDecoder = (png: Uint8Array) => Promise<Gray16>

export function depthDecoder(): DepthDecoder {
  return (png) => decodePng16Async(png, inflate)
}

/** zlib-format inflate, as PNG stores its image data. */
async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
