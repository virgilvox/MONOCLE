import { reactive, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
// The session orders calls between the camera, the capture loop, the store and
// the Ciclop; each is replaced with a recorder so only that order is tested.
const hoisted = vi.hoisted(() => ({
  capture: null as null | Record<string, unknown>,
  loop: null as null | Record<string, ReturnType<typeof vi.fn>>,
}))

vi.mock('../stores/capture', () => ({ useCaptureStore: () => hoisted.capture }))
vi.mock('../stores/engine', () => ({
  useEngineStore: () => ({ status: 'ready', resetProgress: vi.fn() }),
}))
vi.mock('./useCaptureLoop', () => ({ useCaptureLoop: () => hoisted.loop }))

import { createScanSession, type ScanSessionOptions } from './useScanSession'

function fakeCapture() {
  const store = reactive({
    scanning: false,
    sessionId: null as string | null,
    needsEmptyScene: false,
    needsPlacement: false,
    beginScan: vi.fn(async () => {
      // Main answers after a delay: a second click lands before scanning flips.
      await new Promise((resolve) => setTimeout(resolve, 5))
      store.sessionId = '/tmp/session'
      store.scanning = true
    }),
    endScan: vi.fn(async () => {
      store.scanning = false
    }),
    skipEmptyScene: vi.fn(),
    confirmPlacement: vi.fn(),
  })
  return store
}

function session(overrides: Partial<ScanSessionOptions> = {}) {
  const options: ScanSessionOptions = {
    camera: {} as ScanSessionOptions['camera'],
    grab: async () => null,
    showCamera: vi.fn(),
    liveEnabled: ref(false),
    canLive: ref(false),
    startLive: vi.fn(),
    stopLive: vi.fn(),
    ...overrides,
  }
  return { options, scan: createScanSession(options) }
}

function handheldScan(begins: boolean) {
  const order: string[] = []
  return {
    order,
    begin: vi.fn(async () => {
      order.push('begin')
      return begins
    }),
    finish: vi.fn(async () => {
      order.push('finish')
      return true
    }),
    cancel: vi.fn(),
  }
}

describe('createScanSession', () => {
  beforeEach(() => {
    hoisted.capture = fakeCapture()
    hoisted.loop = {
      resetGate: vi.fn(),
      startLoop: vi.fn(),
      stopLoop: vi.fn(),
      grabFrame: vi.fn(),
      captureEmptyScene: vi.fn(),
    }
  })

  it('starts one scan when Start is pressed twice quickly', async () => {
    const { scan } = session()
    await Promise.all([scan.toggleScan(), scan.toggleScan()])
    expect(hoisted.capture!.beginScan).toHaveBeenCalledTimes(1)
    expect(hoisted.loop!.startLoop).toHaveBeenCalledTimes(1)
  })

  it('stops the loop, the live mesh and the session on a second press', async () => {
    const { scan, options } = session()
    await scan.toggleScan()
    await scan.toggleScan()
    expect(hoisted.loop!.stopLoop).toHaveBeenCalled()
    expect(options.stopLive).toHaveBeenCalled()
    expect(hoisted.capture!.endScan).toHaveBeenCalledTimes(1)
  })

  it('waits for the empty scene before capturing a turned object', async () => {
    hoisted.capture!.beginScan = vi.fn(async () => {
      Object.assign(hoisted.capture!, { scanning: true, needsEmptyScene: true })
    })
    const { scan } = session()
    await scan.toggleScan()
    expect(hoisted.loop!.startLoop).not.toHaveBeenCalled()
  })

  it('runs a laser scan without an empty scene, and ends the scan after it', async () => {
    const runLaserScan = vi.fn(async () => {})
    const run = { runLaserScan, runTurntable: vi.fn(), cancel: vi.fn() }
    const { scan } = session({
      ciclop: { run: run as never, mode: () => 'laser' },
    })
    await scan.toggleScan()
    await vi.waitFor(() => expect(hoisted.capture!.endScan).toHaveBeenCalled())
    expect(hoisted.capture!.skipEmptyScene).toHaveBeenCalled()
    expect(runLaserScan).toHaveBeenCalledTimes(1)
    expect(hoisted.loop!.startLoop).not.toHaveBeenCalled()
  })

  it('runs a hand-held depth scan without an empty scene, until it is finished', async () => {
    const handheld = handheldScan(true)
    const { scan } = session({
      handheld: { scan: handheld as never, active: () => true, preset: () => 'room' },
    })
    await scan.toggleScan()
    expect(hoisted.capture!.skipEmptyScene).toHaveBeenCalled()
    expect(handheld.begin).toHaveBeenCalledWith('room')
    expect(hoisted.loop!.startLoop).not.toHaveBeenCalled()
    expect(hoisted.capture!.endScan).not.toHaveBeenCalled()

    const end = hoisted.capture!.endScan as ReturnType<typeof vi.fn>
    end.mockImplementation(async () => handheld.order.push('end'))
    await scan.toggleScan()
    // What was fused is staged while the session is still open.
    expect(handheld.order).toEqual(['begin', 'finish', 'end'])
  })

  it('ends the session when a hand-held scan cannot begin', async () => {
    const handheld = handheldScan(false)
    const { scan } = session({
      handheld: { scan: handheld as never, active: () => true, preset: () => 'object' },
    })
    await scan.toggleScan()
    expect(hoisted.capture!.endScan).toHaveBeenCalledTimes(1)
  })

  it('leaves the hand-held scan alone for other methods', async () => {
    const handheld = handheldScan(true)
    const { scan } = session({
      handheld: { scan: handheld as never, active: () => false, preset: () => 'object' },
    })
    await scan.toggleScan()
    expect(handheld.begin).not.toHaveBeenCalled()
    expect(hoisted.loop!.startLoop).toHaveBeenCalled()
  })

  it('drops an open hand-held scan when disposed', () => {
    const handheld = handheldScan(true)
    const { scan } = session({
      handheld: { scan: handheld as never, active: () => true, preset: () => 'object' },
    })
    scan.dispose()
    expect(handheld.cancel).toHaveBeenCalled()
  })
})
