/**
 * One depth frame from several taken while nothing moved: the per-pixel
 * median of the readings. A structured-light sensor's noise is roughly
 * independent from frame to frame, so the median of five frames halves it
 * or better, and unlike the mean it ignores the odd wild reading at an edge.
 *
 * Zero is "no reading". A pixel keeps a value only when at least `minValid`
 * of the frames read it (by default, more than half), so a pixel that
 * flickers on and off at a silhouette stays empty rather than taking
 * whichever reading happened to land.
 */

export function medianOfFrames(frames: Uint16Array[], minValid?: number): Uint16Array {
  if (frames.length === 0) throw new Error('no frames to take the median of')
  const pixels = frames[0].length
  for (const frame of frames) {
    if (frame.length !== pixels) {
      throw new Error(`frames differ in size: ${frame.length} and ${pixels} values`)
    }
  }
  const need = minValid ?? Math.floor(frames.length / 2) + 1
  if (need < 1 || need > frames.length) {
    throw new Error(`minValid must be between 1 and ${frames.length}, got ${need}`)
  }
  const out = new Uint16Array(pixels)
  const values = new Uint16Array(frames.length)
  for (let i = 0; i < pixels; i++) {
    let n = 0
    for (const frame of frames) {
      const v = frame[i]
      if (v === 0) continue
      // Insertion sort: there are only a handful of frames.
      let j = n++
      while (j > 0 && values[j - 1] > v) {
        values[j] = values[j - 1]
        j--
      }
      values[j] = v
    }
    if (n < need) continue
    out[i] = n % 2 === 1 ? values[n >> 1] : Math.round((values[n / 2 - 1] + values[n / 2]) / 2)
  }
  return out
}
