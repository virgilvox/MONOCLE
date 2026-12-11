import { reactive, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StagedFrame } from './useCaptureLoop'

// The session orders calls between the camera, the capture loop, the store and
// the Ciclop; each is replaced with a recorder so only that order is tested.
const hoisted = vi.hoisted(() => ({
  capture: null as null | Record<string, unknown>,
  loop: null as null | Record<string, ReturnType<typeof vi.fn>>,
  onStaged: null as null | ((frame: StagedFrame) => Promise<void>),
}))

vi.mock('../stores/capture', () => ({ useCaptureStore: () => hoisted.capture }))
vi.mock('../stores/engine', () => ({
  useEngineStore: () => ({ status: 'ready', resetProgress: vi.fn() }),
}))
vi.mock('./useCaptureLoop', () => ({
  useCaptureLoop: (options: { onStaged: (frame: StagedFrame) => Promise<void> }) => {
    hoisted.onStaged = options.onStaged
    return hoisted.loop
  },
}))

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

function depthSensor(streaming: boolean) {
  return {
    resetScan: vi.fn(),
    ensureStreaming: vi.fn(async () => streaming),
    stageDepth: vi.fn(async () => {}),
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

  it('does not start a depth camera scan when the sensor will not stream', async () => {
    const sensor = depthSensor(false)
    const { scan } = session({ depth: { sensor: sensor as never, active: () => true } })
    await scan.toggleScan()
    expect(sensor.ensureStreaming).toHaveBeenCalled()
    expect(hoisted.capture!.beginScan).not.toHaveBeenCalled()
  })

  it('stages the depth for each kept frame of a depth camera scan', async () => {
    const sensor = depthSensor(true)
    const { scan } = session({ depth: { sensor: sensor as never, active: () => true } })
    await scan.toggleScan()
    await hoisted.onStaged!({ index: 3, grabbedAt: 1000, width: 640, height: 480 })
    expect(sensor.stageDepth).toHaveBeenCalledWith('/tmp/session', 3, 1000, 640, 480)
  })

  it('stages no depth when the scan does not use a depth camera', async () => {
    const sensor = depthSensor(true)
    const { scan } = session({ depth: { sensor: sensor as never, active: () => false } })
    await scan.toggleScan()
    await hoisted.onStaged!({ index: 0, grabbedAt: 1000, width: 640, height: 480 })
    expect(sensor.stageDepth).not.toHaveBeenCalled()
  })
})
