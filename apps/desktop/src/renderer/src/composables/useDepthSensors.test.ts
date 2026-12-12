import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDepthSensors } from './useDepthSensors'

const ASTRA = { uri: 'u', name: 'Orbbec Astra Pro', usbVendorId: 1, usbProductId: 2 }

function installApi(sensors: () => Promise<unknown>) {
  const api = { depth: { sensors: vi.fn(sensors) } }
  ;(globalThis as unknown as { window: unknown }).window = { api }
  return api
}

describe('useDepthSensors', () => {
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window
  })

  it('lists the sensors plugged in', async () => {
    installApi(() => Promise.resolve({ runtime: 'ready', sensors: [ASTRA] }))
    const list = useDepthSensors()
    await list.refresh()
    expect(list.supported.value).toBe(true)
    expect(list.sensors.value).toEqual([ASTRA])
    expect(list.status.value).toBe('idle')
  })

  it('says when this build cannot open depth sensors', async () => {
    installApi(() => Promise.resolve({ runtime: 'not-built', sensors: [] }))
    const list = useDepthSensors()
    await list.refresh()
    expect(list.supported.value).toBe(false)
  })

  it('looks once at a time, and reports a failure in plain words', async () => {
    let fail: (error: Error) => void = () => {}
    const api = installApi(() => new Promise((_resolve, reject) => (fail = reject)))
    const list = useDepthSensors()
    const first = list.refresh()
    void list.refresh()
    expect(api.depth.sensors).toHaveBeenCalledTimes(1)
    expect(list.status.value).toBe('checking')
    fail(new Error('[device] No depth sensor is connected'))
    await first
    expect(list.error.value).toBeTruthy()
    expect(list.status.value).toBe('idle')
  })
})
