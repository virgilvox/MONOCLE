import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useCiclopStore } from './ciclop'
import { FakeHorus } from '../lib/ciclop/fakeHorus'
import { CICLOP_SETTINGS_KEY } from '../lib/ciclop/settings'

function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
    clear: () => data.clear(),
    key: () => null,
    length: 0,
  }
}

describe('ciclop store', () => {
  let storage: Storage

  beforeEach(() => {
    storage = memoryStorage()
    vi.stubGlobal('window', { localStorage: storage })
    setActivePinia(createPinia())
  })
  afterEach(() => vi.unstubAllGlobals())

  it('sets a calibration aside once the camera is turned from where it was made', () => {
    const store = useCiclopStore()
    const calibration = { version: 1, source: 'chessboard', camera: {}, platform: {}, lasers: [] }
    store.settings.rotation = 90
    store.setCalibration(calibration as never)
    expect(store.calibrated).toBe(true)
    expect(store.plainCalibration()).not.toBeNull()
    store.settings.rotation = 270
    expect(store.calibrationStale).toBe(true)
    expect(store.calibrated).toBe(false)
    expect(store.plainCalibration()).toBeNull()
    store.settings.rotation = 90
    expect(store.calibrated).toBe(true)
  })

  it('connects, sets Horus speeds, and follows the board', async () => {
    const fake = new FakeHorus()
    const ciclop = useCiclopStore()
    await ciclop.connectWith(fake)
    expect(ciclop.connected).toBe(true)
    expect(ciclop.firmware).toBe('0.2')
    expect(fake.sent).toEqual(['G50', 'G1F200', '$120=200'])

    await ciclop.jog(10)
    expect(ciclop.position).toBe(10)
    expect(fake.angle).toBe(10)
    await ciclop.toggleLaser(1)
    expect(ciclop.lasers[1]).toBe(true)
    expect(fake.lasers).toEqual([false, true])

    await ciclop.disconnect()
    expect(ciclop.connected).toBe(false)
    expect(fake.lasers).toEqual([false, false])
    expect(fake.closed).toBe(true)
  })

  it('shows a board error in the panel instead of throwing', async () => {
    const ciclop = useCiclopStore()
    await ciclop.connectWith(new FakeHorus({ refuse: ['M71T1'] }))
    await ciclop.toggleLaser(0)
    expect(ciclop.error).toMatch(/refused "M71T1"/)
    expect(ciclop.lasers[0]).toBe(false)
  })

  it('refuses a board without Horus firmware and stays disconnected', async () => {
    const ciclop = useCiclopStore()
    await expect(
      ciclop.connectWith(new FakeHorus({ banner: "Grbl 1.1h ['$' for help]" })),
    ).rejects.toThrow()
    expect(ciclop.status).toBe('disconnected')
  })

  it('remembers settings and the calibration, and sends plain data', async () => {
    const ciclop = useCiclopStore()
    ciclop.settings.lasers = 'left'
    const calibration = {
      version: 1,
      source: 'chessboard',
      camera: { fx: 1, fy: 1, cx: 0, cy: 0, width: 960, height: 1280, distortion: [0, 0, 0, 0, 0] },
      platform: {
        rotation: [
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 1],
        ],
        translation: [0, 0, 0],
      },
      lasers: [null, null],
      direction: 1,
      report: {},
    } as const
    ciclop.setCalibration(JSON.parse(JSON.stringify(calibration)))
    await nextTick()

    expect(ciclop.calibrated).toBe(true)
    const options = ciclop.scanOptions
    expect(options.lasers).toEqual([0])
    // IPC clones what it sends: a reactive proxy would not survive that.
    expect(() => structuredClone(options)).not.toThrow()

    const saved = JSON.parse(storage.getItem(CICLOP_SETTINGS_KEY)!)
    expect(saved.lasers).toBe('left')
    expect(saved.calibration.source).toBe('chessboard')

    setActivePinia(createPinia())
    expect(useCiclopStore().settings.calibration?.source).toBe('chessboard')
  })
})
