/**
 * A frame's colour image decoded to RGBA in the fusion worker, at the depth
 * frame's size, for the tracker's colour term. The decode matches the
 * tracking harness (scripts/gpu-harness/trackRecordingEntry.ts): no colour
 * space conversion, so the tracker sees the values the file holds.
 *
 * The image is registered to the depth already (the same viewpoint); one at
 * another resolution is scaled to the depth's.
 */

import type { EncodedImage } from '../../../../shared/sensorRelay'

export type ColourDecoder = (
  image: Pick<EncodedImage, 'type' | 'data'>,
  width: number,
  height: number,
) => Promise<Uint8ClampedArray>

export function colourDecoder(): ColourDecoder {
  let context: OffscreenCanvasRenderingContext2D | null = null
  return async (image, width, height) => {
    const bitmap = await createImageBitmap(new Blob([image.data], { type: image.type }), {
      colorSpaceConversion: 'none',
      premultiplyAlpha: 'none',
    })
    try {
      const canvas = context?.canvas
      if (!context || canvas?.width !== width || canvas.height !== height) {
        context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
        if (!context) throw new Error('This worker cannot draw a colour image.')
      }
      context.drawImage(bitmap, 0, 0, width, height)
      return context.getImageData(0, 0, width, height).data
    } finally {
      bitmap.close()
    }
  }
}
