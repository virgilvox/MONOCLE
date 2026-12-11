import type { DepthPreviewNote } from '@monoclejs/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDepthSensor } from './useDepthSensor'

const SENSOR = { name: 'Orbbec Astra Pro', uri: 'u', width: 640, height: 480, k: [] }
const FRAME = {
  width: 1,
  height: 1,
  depthMm: 'AAA=',
  validShare: 1,
  nearMm: 900,
  medianMm: 900,
  index: 4,
  hostTime: 1,
}

// The preload bridge: the stream resolves or fails when a test says so.
function installApi() {
  let listener: ((note: DepthPreviewNote) => void) | null = null
  let endStream: (() => void) | null = null
  let failStream: ((error: Error) => void) | null = null
  const api = {
    depth: {
      sensors: vi.fn(() =>
        Promise.resolve({
          runtime: 'ready',
          sensors: [{ uri: 'u', name: 'Orbbec Astra Pro', usbVendorId: 1, usbProductId: 2 }],
        }),
      ),
      stream: vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            endStream = resolve
            failStream = reject
          }),
      ),
      stage: vi.fn((request: { index: number }) =>
        api.stageResult instanceof Error
          ? Promise.reject(api.stageResult)
          : Promise.resolve({ ...(api.stageResult as object), index: request.index }),
      ),
      onPreview: vi.fn((fn: (note: DepthPreviewNote) => void) => {
        listener = fn
        return () => {
          listener = null
        }
      }),
    },
    stageResult: { index: 0, validShare: 0.8, gapMs: 12 } as unknown,
    sidecar: {
      cancel: vi.fn(() => {
        endStream?.()
        return Promise.resolve()
      }),
    },
  }
  ;(globalThis as unknown as { window: unknown }).window = { api }
  return {
    api,
    emit: (note: DepthPreviewNote) => listener?.(note),
    fail: (message: string) => failStream?.(new Error(message)),
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('useDepthSensor', () => {
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window
  })

  it('lists the sensors plugged in', async () => {
    installApi()
    const depth = useDepthSensor()
    await depth.refresh()
    expect(depth.supported.value).toBe(true)
    expect(depth.sensors.value.map((s) => s.name)).toEqual(['Orbbec Astra Pro'])
    expect(depth.status.value).toBe('idle')
  })

  it('streams once the sensor reports, and clears when stopped', async () => {
    const fake = installApi()
    const depth = useDepthSensor()
    const running = depth.start('openni2', 'u')
    expect(fake.api.depth.stream).toHaveBeenCalledWith({ sensor: 'openni2', uri: 'u' })
    expect(depth.status.value).toBe('starting')
    fake.emit({ jobId: 'depth-1', sensor: SENSOR })
    fake.emit({ jobId: 'depth-1', ...FRAME })
    expect(depth.status.value).toBe('streaming')
    expect(depth.frame.value?.index).toBe(4)
    await depth.stop()
    await running
    expect(depth.status.value).toBe('idle')
    expect(depth.frame.value).toBeNull()
    expect(fake.api.sidecar.cancel).toHaveBeenCalledWith(['depth'])
  })

  it('shows why a stream failed and ignores late previews', async () => {
    const fake = installApi()
    const depth = useDepthSensor()
    const running = depth.start('openni2')
    fake.fail(
      "Error invoking remote method 'depth:stream': Error: [device] No depth sensor is connected",
    )
    await running
    await flush()
    fake.emit({ jobId: 'depth-1', ...FRAME })
    expect(depth.error.value).toBe('No depth sensor is connected.')
    expect(depth.frame.value).toBeNull()
  })

  it('starts the last sensor for a scan and resolves once it streams', async () => {
    const fake = installApi()
    const depth = useDepthSensor()
    depth.uri.value = 'u'
    const ready = depth.ensureStreaming(1000)
    expect(fake.api.depth.stream).toHaveBeenCalledWith({ sensor: 'openni2', uri: 'u' })
    fake.emit({ jobId: 'depth-1', sensor: SENSOR })
    await expect(ready).resolves.toBe(true)
    // Already streaming: no second stream.
    await expect(depth.ensureStreaming(1000)).resolves.toBe(true)
    expect(fake.api.depth.stream).toHaveBeenCalledTimes(1)
  })

  it('gives up on a sensor that sends nothing, and says so', async () => {
    const fake = installApi()
    const depth = useDepthSensor()
    await expect(depth.ensureStreaming(5)).resolves.toBe(false)
    expect(depth.error.value).toMatch(/sent no frames/)
    expect(fake.api.sidecar.cancel).toHaveBeenCalledWith(['depth'])
  })

  it('stages depth by capture time in seconds and counts frames without it', async () => {
    const fake = installApi()
    const depth = useDepthSensor()
    await depth.stageDepth('s', 3, 1_700_000_000_500, 640, 480)
    expect(fake.api.depth.stage).toHaveBeenCalledWith({
      sessionId: 's',
      index: 3,
      captureTime: 1_700_000_000.5,
      colorWidth: 640,
      colorHeight: 480,
    })
    expect(depth.framesWithoutDepth.value).toBe(0)
    fake.api.stageResult = { validShare: 0, gapMs: null }
    await depth.stageDepth('s', 4, 0, 640, 480)
    expect(depth.framesWithoutDepth.value).toBe(1)
    fake.api.stageResult = new Error('[device] The depth sensor is not streaming')
    await depth.stageDepth('s', 5, 0, 640, 480)
    expect(depth.framesWithoutDepth.value).toBe(2)
    expect(depth.stageError.value).toBe('The depth sensor is not streaming.')
    depth.resetScan()
    expect(depth.framesWithoutDepth.value).toBe(0)
    expect(depth.stageError.value).toBeNull()
  })
})
