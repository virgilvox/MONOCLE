import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The board, the capture store and the frame encoder are recorders, so the
// tests see the order a run drives them in and that it always parks.
const hoisted = vi.hoisted(() => ({
  ciclop: null as null | Record<string, unknown>,
  capture: null as null | Record<string, ReturnType<typeof vi.fn>>,
}))

vi.mock('../stores/ciclop', () => ({ useCiclopStore: () => hoisted.ciclop }))
vi.mock('../stores/capture', () => ({ useCaptureStore: () => hoisted.capture }))
vi.mock('./useFrameEncoder', () => ({
  encodeBitmapToPng: vi.fn(async () => new Uint8Array([137, 80, 78, 71])),
}))

import { useCiclopRun } from './useCiclopRun'

function fakeBoard() {
  const calls: string[] = []
  return {
    calls,
    settings: {
      views: 4,
      lasers: 'both',
      laserStep: 90,
      pattern: { rows: 6, columns: 11, squareMm: 13 },
    },
    requireBoard: vi.fn(),
    zero: vi.fn(async () => void calls.push('zero')),
    moveTo: vi.fn(async (angle: number) => void calls.push(`move ${angle}`)),
    setLaser: vi.fn(async (laser: number, on: boolean) => void calls.push(`laser ${laser} ${on}`)),
    park: vi.fn(async () => void calls.push('park')),
    plainCalibration: vi.fn(() => null),
    setCalibration: vi.fn(),
  }
}

function bitmap() {
  return { width: 64, height: 48, close: vi.fn() } as unknown as ImageBitmap
}

function decode(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes))
}

describe('useCiclopRun', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    hoisted.ciclop = fakeBoard()
    hoisted.capture = {
      stageIntrinsics: vi.fn(async () => {}),
      stageFrame: vi.fn(async () => {}),
      stageTurntable: vi.fn(async () => {}),
      stageLaserStep: vi.fn(async () => {}),
    }
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function finish<T>(promise: Promise<T>): Promise<T> {
    await vi.runAllTimersAsync()
    return promise
  }

  it('turns through every view, staging a frame and the angles so far at each', async () => {
    const run = useCiclopRun({ grab: async () => bitmap() })
    expect(await finish(run.runTurntable())).toBe(true)

    const board = hoisted.ciclop as ReturnType<typeof fakeBoard>
    expect(board.calls).toEqual(['zero', 'move 0', 'move 90', 'move 180', 'move 270', 'park'])
    expect(hoisted.capture!.stageIntrinsics).toHaveBeenCalledTimes(1)
    expect(hoisted.capture!.stageFrame).toHaveBeenCalledTimes(4)
    const records = hoisted.capture!.stageTurntable!.mock.calls.map(
      ([bytes]) => (decode(bytes as Uint8Array) as { angles: number[] }).angles,
    )
    expect(records).toEqual([[0], [0, 90], [0, 90, 180], [0, 90, 180, 270]])
    expect(run.running.value).toBeNull()
    expect(run.done.value).toBe(4)
  })

  it('stages each angle before its frame, so a frame never lacks one', async () => {
    const order: string[] = []
    hoisted.capture!.stageFrame!.mockImplementation(async () => {
      order.push('frame')
    })
    hoisted.capture!.stageTurntable!.mockImplementation(async () => {
      order.push('angles')
    })
    const run = useCiclopRun({ grab: async () => bitmap() })
    expect(await finish(run.runTurntable())).toBe(true)
    expect(order.slice(0, 4)).toEqual(['angles', 'frame', 'angles', 'frame'])
  })

  it('parks and says why when the camera stops mid-run', async () => {
    let frames = 0
    const run = useCiclopRun({ grab: async () => (++frames > 2 ? null : bitmap()) })
    expect(await finish(run.runTurntable())).toBe(false)
    expect(run.error.value).toMatch(/camera stopped/)
    expect((hoisted.ciclop as ReturnType<typeof fakeBoard>).calls.at(-1)).toBe('park')
  })

  it('stops quietly when cancelled, and still parks', async () => {
    const run = useCiclopRun({ grab: async () => bitmap() })
    const promise = run.runTurntable()
    run.cancel()
    expect(await finish(promise)).toBe(false)
    expect(run.error.value).toBeNull()
    expect((hoisted.ciclop as ReturnType<typeof fakeBoard>).calls.at(-1)).toBe('park')
  })

  it('refuses a second run while one is going', async () => {
    const run = useCiclopRun({ grab: async () => bitmap() })
    const first = run.runTurntable()
    expect(await run.runLaserScan()).toBe(false)
    await finish(first)
  })

  it('shows a board error and parks', async () => {
    const board = hoisted.ciclop as ReturnType<typeof fakeBoard>
    board.moveTo.mockRejectedValueOnce(new Error('The board did not answer.'))
    const run = useCiclopRun({ grab: async () => bitmap() })
    expect(await finish(run.runTurntable())).toBe(false)
    expect(run.error.value).toBe('The board did not answer.')
    expect(board.calls.at(-1)).toBe('park')
  })

  describe('laser runs', () => {
    beforeEach(() => {
      // The stripe finder reads pixels through a 2D canvas.
      class FakeCanvas {
        constructor(
          readonly width: number,
          readonly height: number,
        ) {}
        getContext() {
          return {
            drawImage: () => {},
            getImageData: (_x: number, _y: number, w: number, h: number) => ({
              data: new Uint8ClampedArray(w * h * 4),
              width: w,
              height: h,
            }),
          }
        }
      }
      vi.stubGlobal('OffscreenCanvas', FakeCanvas)
    })

    it('fires each laser in turn at every stop and turns it off again', async () => {
      const run = useCiclopRun({ grab: async () => bitmap() })
      expect(await finish(run.runLaserScan())).toBe(true)
      const board = hoisted.ciclop as ReturnType<typeof fakeBoard>
      expect(board.calls.slice(0, 6)).toEqual([
        'zero',
        'move 0',
        'laser 0 true',
        'laser 0 false',
        'laser 1 true',
        'laser 1 false',
      ])
      expect(hoisted.capture!.stageLaserStep).toHaveBeenCalledTimes(4)
      expect(board.calls.at(-1)).toBe('park')
    })

    it('frees a calibration sweep and reports a failed calibration plainly', async () => {
      const discard = vi.fn(async () => {})
      vi.stubGlobal('window', {
        api: {
          session: {
            begin: vi.fn(async () => '/tmp/sweep'),
            end: vi.fn(async () => {}),
            discard,
            stageFrame: vi.fn(async () => 1),
          },
          ciclop: {
            calibrate: vi.fn(async () => {
              throw new Error("Error invoking remote method 'ciclop:calibrate': no laser line")
            }),
          },
        },
      })
      const run = useCiclopRun({ grab: async () => bitmap() })
      expect(await finish(run.calibrateOnEmptyPlatform())).toBeNull()
      expect(run.error.value).toBeTruthy()
      expect(run.error.value).not.toMatch(/invoking remote method/)
      expect(discard).toHaveBeenCalledWith('/tmp/sweep')
      expect(run.running.value).toBeNull()
    })
  })
})
