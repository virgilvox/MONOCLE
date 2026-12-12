import { describe, expect, it } from 'vitest'
import { identity, invertRigid, multiply, poseDistance, type Mat4 } from '../../math/mat4'
import { expTwist } from '../../math/se3'
import { testCamera } from '../../testing/scenes'
import { gridCentre } from '../../volume/grid'
import type { TrackOutcome, TrackStatus } from '../outcome'
import {
  DEFAULT_HANDHELD_OPTIONS,
  HandheldSession,
  predictPose,
  type FrameColour,
  type TrackerPort,
} from './handheldSession'
import { KeyframeStore } from './keyframes'
import { thumbnail, thumbnailDistance } from './thumbnail'
import { centralDepth, placeVolume, VOLUME_PRESETS } from './volumePlacement'

/** A flat frame at `mm` millimetres, with an optional empty left share. */
function flatFrame(width: number, height: number, mm: number, emptyLeft = 0): Uint16Array {
  const raw = new Uint16Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = Math.round(width * emptyLeft); x < width; x++) raw[y * width + x] = mm
  }
  return raw
}

function outcome(pose: Mat4, status: TrackStatus, fused = status === 'good'): TrackOutcome {
  return {
    pose,
    status,
    fused,
    inlierShare: 0.8,
    freeShare: 0,
    rms: 0.001,
    jump: 0,
    jumpAngle: 0,
    conditioning: 1000,
    residuals: 5000,
    depthPixels: 6000,
    iterations: 10,
    eigenvalues: [],
  }
}

/** A port that answers from a script and records what it was asked. */
class FakePort implements TrackerPort {
  readonly calls: {
    kind: 'fuseAt' | 'track' | 'retrack'
    pose: Mat4
    fuse?: boolean
    colour?: FrameColour
  }[] = []
  constructor(
    private readonly answer: (
      kind: 'track' | 'retrack',
      initial: Mat4,
      call: number,
    ) => TrackOutcome,
  ) {}
  fuseAt(_raw: Uint16Array, pose: Mat4): void {
    this.calls.push({ kind: 'fuseAt', pose })
  }
  async track(
    _raw: Uint16Array,
    initial: Mat4,
    fuse: boolean,
    colour?: FrameColour,
  ): Promise<TrackOutcome> {
    this.calls.push({ kind: 'track', pose: initial, fuse, colour })
    const o = this.answer('track', initial, this.calls.length - 1)
    return { ...o, fused: o.status === 'good' && fuse }
  }
  async retrack(initial: Mat4): Promise<TrackOutcome> {
    this.calls.push({ kind: 'retrack', pose: initial })
    return { ...this.answer('retrack', initial, this.calls.length - 1), fused: false }
  }
}

const size = { width: 64, height: 48 }
const frame = flatFrame(64, 48, 1000)

describe('thumbnail', () => {
  it('block-averages depth into metres', () => {
    const t = thumbnail(flatFrame(80, 60, 1500), 80, 60, 0.001)
    expect(t.width).toBe(40)
    expect(t.height).toBe(30)
    expect(Array.from(new Set(t.data))).toEqual([Math.fround(1.5)])
  })

  it('leaves a cell empty when under a quarter of it has readings', () => {
    const raw = new Uint16Array(80 * 60)
    raw[0] = 1000 // one reading in a 2x2 cell: exactly a quarter, kept
    raw[2] = 1000
    raw[3] = 1000
    const t = thumbnail(raw, 80, 60, 0.001, 20, 15) // 4x4 cells: a quarter is 4
    expect(t.data[0]).toBe(0)
    raw[80] = raw[81] = 1000
    expect(thumbnail(raw, 80, 60, 0.001, 20, 15).data[0]).toBeCloseTo(1, 6)
  })

  it('measures the mean depth difference plus a penalty for one-sided cells', () => {
    const a = thumbnail(flatFrame(80, 60, 1000), 80, 60, 0.001)
    const b = thumbnail(flatFrame(80, 60, 1100), 80, 60, 0.001)
    expect(thumbnailDistance(a, a)).toBe(0)
    expect(thumbnailDistance(a, b)).toBeCloseTo(0.1, 5)
    const half = thumbnail(flatFrame(80, 60, 1000, 0.5), 80, 60, 0.001)
    expect(thumbnailDistance(a, half)).toBeCloseTo(0.25 * 0.5, 5)
  })

  it('calls thumbnails that barely overlap unrelated', () => {
    const a = thumbnail(flatFrame(80, 60, 1000), 80, 60, 0.001)
    const sliver = thumbnail(flatFrame(80, 60, 1000, 0.9), 80, 60, 0.001)
    expect(thumbnailDistance(a, sliver)).toBe(Infinity)
    expect(() => thumbnailDistance(a, thumbnail(frame, 64, 48, 0.001, 10, 10))).toThrow()
  })
})

describe('keyframes', () => {
  const thumbAt = (mm: number) => () => thumbnail(flatFrame(80, 60, mm), 80, 60, 0.001)

  it('adds a keyframe only after the camera moves or turns far enough', () => {
    const store = new KeyframeStore({ distance: 0.1, angle: 0.2, max: 10 })
    expect(store.consider(0, identity(), thumbAt(1000))).toBe(true)
    expect(store.consider(1, expTwist([0.05, 0, 0, 0, 0, 0]), thumbAt(1000))).toBe(false)
    expect(store.consider(2, expTwist([0.12, 0, 0, 0, 0, 0]), thumbAt(1000))).toBe(true)
    expect(store.consider(3, expTwist([0.12, 0, 0, 0, 0.25, 0]), thumbAt(1000))).toBe(true)
    expect(store.size).toBe(3)
  })

  it('thins every other keyframe past the cap, keeping the first and latest', () => {
    const store = new KeyframeStore({ distance: 0.01, angle: 1, max: 4 })
    for (let i = 0; i < 5; i++) store.consider(i, expTwist([i * 0.1, 0, 0, 0, 0, 0]), thumbAt(1000))
    expect(store.size).toBeLessThanOrEqual(4)
    const ranked = store.ranked(thumbAt(1000)(), 10).map((k) => k.index)
    expect(ranked).toContain(0)
    expect(ranked).toContain(4)
  })

  it('ranks keyframes by how alike their depth looks', () => {
    const store = new KeyframeStore({ distance: 0.01, angle: 1, max: 10 })
    store.consider(0, identity(), thumbAt(800))
    store.consider(1, expTwist([0.1, 0, 0, 0, 0, 0]), thumbAt(1500))
    store.consider(2, expTwist([0.2, 0, 0, 0, 0, 0]), thumbAt(1050))
    const probe = thumbAt(1000)()
    expect(store.ranked(probe, 2).map((k) => k.index)).toEqual([2, 0])
  })
})

describe('volume placement', () => {
  it('takes the median of the central third within range', () => {
    const raw = flatFrame(90, 90, 2000)
    for (let y = 30; y < 60; y++)
      for (let x = 30; x < 60; x++) raw[y * 90 + x] = y < 45 ? 900 : 9000
    // Half of the middle reads 0.9 m, half 9 m (out of range): the median is 0.9 m.
    expect(centralDepth(raw, 90, 90, 0.001, { min: 0.2, max: 5 })).toBeCloseTo(0.9, 6)
    expect(centralDepth(new Uint16Array(90 * 90), 90, 90, 0.001, { min: 0.2, max: 5 }, 1.25)).toBe(
      1.25,
    )
  })

  it('centres an object volume where the first view lands', () => {
    const k = testCamera(64, 48)
    const pose = expTwist([0.3, -0.2, 0.1, 0, 0.4, 0])
    const grid = placeVolume({ ...VOLUME_PRESETS.object, kind: 'object' }, frame, k, 0.001, pose)
    const c = gridCentre(grid)
    for (let a = 0; a < 3; a++) expect(c[a]).toBeCloseTo(pose[12 + a] + pose[8 + a] * 1, 6)
    expect(grid.dims).toEqual([256, 256, 256])
    expect(grid.voxelSize).toBe(0.003)
  })

  it('puts a room only a quarter of its size ahead, so turning in place stays inside', () => {
    const k = testCamera(64, 48)
    const far = flatFrame(64, 48, 4000)
    const grid = placeVolume({ ...VOLUME_PRESETS.room, kind: 'room' }, far, k, 0.001, identity())
    expect(gridCentre(grid)[2]).toBeCloseTo(5.12 / 4, 6)
    expect(grid.dims).toEqual([256, 256, 256])
  })
})

describe('motion prediction', () => {
  const before = expTwist([0, 0, 0, 0, 0, 0])
  const last = expTwist([0.02, 0, 0.01, 0, 0.03, 0])

  it('repeats the last motion at velocity 1', () => {
    const next = predictPose(last, before)
    const expected = multiply(last, multiply(invertRigid(before), last))
    expect(poseDistance(next, expected).distance).toBeLessThan(1e-12)
  })

  it('holds the last pose at velocity 0 or without a previous pose', () => {
    expect(predictPose(last, before, 0)).toBe(last)
    expect(predictPose(last, null)).toBe(last)
  })

  it('repeats part of the motion in between', () => {
    const half = predictPose(last, before, 0.5)
    const { distance, angle } = poseDistance(last, half)
    expect(distance).toBeCloseTo(Math.hypot(0.01, 0.005), 3)
    expect(angle).toBeCloseTo(0.015, 6)
  })
})

describe('handheld session', () => {
  const options = { ...DEFAULT_HANDHELD_OPTIONS, lostAfter: 3, settleFrames: 2 }
  /** A camera stepping 1 cm along x each frame. */
  const truth = (i: number) => expTwist([0.01 * i, 0, 0, 0, 0, 0])

  it('fuses the first frame where it was placed', async () => {
    const port = new FakePort(() => outcome(identity(), 'good'))
    const session = new HandheldSession(port, truth(0), size, options)
    const f = await session.addFrame(frame)
    expect(f).toMatchObject({ index: 0, status: 'first', fused: true })
    expect(port.calls[0].kind).toBe('fuseAt')
    expect(session.keyframeCount).toBe(1)
  })

  it('starts each frame from the constant-velocity prediction and fuses good frames', async () => {
    let i = 0
    const port = new FakePort(() => outcome(truth(++i), 'good'))
    const session = new HandheldSession(port, truth(0), size, options)
    for (let k = 0; k < 4; k++) await session.addFrame(frame)
    const tracks = port.calls.filter((c) => c.kind === 'track')
    // Frame 1 starts at frame 0; frame 2 on extrapolates the 1 cm step.
    expect(poseDistance(tracks[0].pose, truth(0)).distance).toBeLessThan(1e-12)
    expect(poseDistance(tracks[1].pose, truth(2)).distance).toBeLessThan(1e-12)
    expect(poseDistance(tracks[2].pose, truth(3)).distance).toBeLessThan(1e-12)
    expect(tracks.every((c) => c.fuse)).toBe(true)
  })

  it('keeps a poor frame’s pose without fusing it or making it a keyframe', async () => {
    const far = expTwist([0.5, 0, 0, 0, 0, 0])
    const port = new FakePort(() => outcome(far, 'poor'))
    const session = new HandheldSession(port, truth(0), size, options)
    await session.addFrame(frame)
    const f = await session.addFrame(frame)
    expect(f).toMatchObject({ status: 'poor', fused: false, pose: far })
    expect(session.lastPose).toBe(far)
    expect(session.keyframeCount).toBe(1)
  })

  it('goes lost after enough failures in a row and reports no pose meanwhile', async () => {
    const port = new FakePort(() => outcome(identity(), 'failed'))
    const session = new HandheldSession(port, truth(0), size, options)
    await session.addFrame(frame)
    for (let k = 0; k < 2; k++) {
      expect((await session.addFrame(frame)).pose).toBeNull()
      expect(session.state).toBe('tracking')
    }
    await session.addFrame(frame)
    expect(session.state).toBe('lost')
    const f = await session.addFrame(frame)
    expect(f).toMatchObject({ status: 'lost', pose: null, fused: false })
  })

  it('relocalises from the last pose, then waits before fusing again', async () => {
    let failing = true
    const port = new FakePort((_, initial) => outcome(initial, failing ? 'failed' : 'good'))
    const session = new HandheldSession(port, truth(0), size, options)
    await session.addFrame(frame)
    for (let k = 0; k < 3; k++) await session.addFrame(frame)
    expect(session.state).toBe('lost')
    failing = false
    const found = await session.addFrame(frame)
    expect(found).toMatchObject({ status: 'good', relocalised: true, fused: false })
    const fuses: boolean[] = []
    for (let k = 0; k < 3; k++) fuses.push((await session.addFrame(frame)).fused)
    // Two settle frames, then fusing resumes.
    expect(fuses).toEqual([false, false, true])
  })

  it('tries keyframes when the last pose does not track', async () => {
    const keyPose = expTwist([0.3, 0, 0, 0, 0, 0])
    let phase: 'build' | 'lost' = 'build'
    const port = new FakePort((kind, initial) => {
      if (phase === 'build') return outcome(keyPose, 'good')
      // Only a start at the keyframe pose tracks.
      return outcome(
        initial,
        kind === 'retrack' && poseDistance(initial, keyPose).distance < 1e-9 ? 'good' : 'failed',
      )
    })
    const session = new HandheldSession(port, truth(0), size, options)
    await session.addFrame(frame)
    await session.addFrame(frame) // jumps 30 cm: a second keyframe at keyPose
    expect(session.keyframeCount).toBe(2)
    phase = 'lost'
    for (let k = 0; k < 3; k++) await session.addFrame(frame)
    expect(session.state).toBe('lost')
    const found = await session.addFrame(frame)
    expect(found.relocalised).toBe(true)
    expect(poseDistance(found.pose!, keyPose).distance).toBeLessThan(1e-9)
    const last = port.calls.slice(-3).map((c) => c.kind)
    expect(last[0]).toBe('track')
    expect(last).toContain('retrack')
  })

  it('hands each frame’s colour to the tracker, relocalising included', async () => {
    let failing = false
    const port = new FakePort((_, initial) => outcome(initial, failing ? 'failed' : 'good'))
    const session = new HandheldSession(port, truth(0), size, options)
    const colour = new Uint8Array(size.width * size.height * 4)
    await session.addFrame(frame, colour)
    await session.addFrame(frame, colour)
    await session.addFrame(frame)
    failing = true
    for (let k = 0; k < 4; k++) await session.addFrame(frame, colour)
    const tracks = port.calls.filter((c) => c.kind === 'track')
    expect(tracks[0].colour).toBe(colour)
    expect(tracks[1].colour).toBeUndefined()
    // The last call is a relocalisation attempt from the last pose.
    expect(session.state).toBe('lost')
    expect(tracks[tracks.length - 1].colour).toBe(colour)
  })
})
