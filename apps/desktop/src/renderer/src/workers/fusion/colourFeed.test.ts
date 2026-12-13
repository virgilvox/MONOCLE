import { describe, expect, it, vi } from 'vitest'
import { ColourFeed, type ColourImage, colourCrop, MAX_SKEW_MS, nearest } from './colourFeed'

// The owner's Astra Pro depth camera at 640x480.
const DEPTH = { fx: 570.34, fy: 570.34, cx: 320, cy: 240, width: 640, height: 480 }

function image(): ColourImage & { closed: boolean } {
  const frame = {
    displayWidth: 640,
    displayHeight: 480,
    closed: false,
    close: () => (frame.closed = true),
  }
  return frame
}

describe('colourCrop', () => {
  it('takes the centred part of the wider colour view the depth camera sees', () => {
    const crop = colourCrop(DEPTH, 640, 480)
    // Colour fx from 63.1 degrees across 640 px is about 521, so the depth
    // view is about 91 percent of the colour image, centred.
    expect(crop.sw / 640).toBeCloseTo(0.914, 2)
    expect(crop.sx + crop.sw / 2).toBeCloseTo(320, 6)
    expect(crop.sy + crop.sh / 2).toBeCloseTo(240, 6)
  })

  it('scales with the colour image size', () => {
    const small = colourCrop(DEPTH, 640, 480)
    const large = colourCrop(DEPTH, 1280, 960)
    expect(large.sw).toBeCloseTo(small.sw * 2, 6)
    expect(large.sx).toBeCloseTo(small.sx * 2, 6)
  })
})

describe('nearest', () => {
  it('picks the frame closest in time, within the skew limit', () => {
    const frames = [
      { at: 1000, image: 'a' },
      { at: 1033, image: 'b' },
      { at: 1066, image: 'c' },
    ]
    expect(nearest(frames, 1040)).toBe('b')
    expect(nearest(frames, 1066 + MAX_SKEW_MS + 1)).toBeUndefined()
    expect(nearest([], 1000)).toBeUndefined()
  })
})

describe('ColourFeed', () => {
  it('draws the frame nearest the depth frame, cropped to the depth view', () => {
    const draw = vi.fn(() => new Uint8ClampedArray(4))
    const feed = new ColourFeed(draw, () => 0)
    const early = image()
    const late = image()
    feed.push(early, 10_000)
    feed.push(late, 10_033)
    expect(feed.live).toBe(true)
    const rgba = feed.registered(10.03, DEPTH)
    expect(rgba).toBeInstanceOf(Uint8ClampedArray)
    expect(draw).toHaveBeenCalledWith(late, colourCrop(DEPTH, 640, 480), 640, 480)
  })

  it('gives nothing for a depth frame far from every colour frame', () => {
    const feed = new ColourFeed(
      () => new Uint8ClampedArray(4),
      () => 0,
    )
    feed.push(image(), 10_000)
    expect(feed.registered(20, DEPTH)).toBeUndefined()
  })

  it('keeps only the last few frames and closes the rest', () => {
    const feed = new ColourFeed(
      () => undefined,
      () => 0,
    )
    const frames = Array.from({ length: 6 }, image)
    frames.forEach((frame, i) => feed.push(frame, i * 33))
    expect(frames.filter((frame) => frame.closed)).toHaveLength(2)
    expect(frames[0]!.closed && frames[1]!.closed).toBe(true)
  })

  it('reads a stream and closes everything when stopped', async () => {
    const feed = new ColourFeed(
      () => undefined,
      () => 1,
    )
    const first = image()
    let push: (frame: ColourImage) => void = () => undefined
    const readable = new ReadableStream<ColourImage>({
      start: (controller) => {
        push = (frame) => controller.enqueue(frame)
      },
    })
    feed.setSource(readable)
    push(first)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(feed.live).toBe(true)
    feed.setSource(null)
    expect(feed.live).toBe(false)
    expect(first.closed).toBe(true)
  })
})
