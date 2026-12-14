import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick, ref } from 'vue'
import { beforeEach, describe, expect, it } from 'vitest'
import { encodeSettings, SETTINGS_KEY, type SavedSettings } from '../lib/settingsCodec'
import { useCaptureStore } from '../stores/capture'
import { useEngineStore } from '../stores/engine'
import { useSetupStore } from '../stores/setup'
import { usePersistedSettings, type SettingsStorage } from './usePersistedSettings'

function memoryStorage(initial: Record<string, string> = {}): SettingsStorage & {
  data: Record<string, string>
} {
  const data = { ...initial }
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value
    },
  }
}

function mount(storage: SettingsStorage) {
  const liveEnabled = ref(false)
  const cameraDeviceId = ref<string | null>(null)
  const scope = effectScope()
  const result = scope.run(() => usePersistedSettings({ liveEnabled, cameraDeviceId, storage }))!
  return { liveEnabled, cameraDeviceId, scope, result }
}

function saved(storage: { data: Record<string, string> }): SavedSettings {
  return JSON.parse(storage.data[SETTINGS_KEY]!) as SavedSettings
}

describe('usePersistedSettings', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('opens the setup on a first launch and saves nothing until something changes', () => {
    const storage = memoryStorage()
    mount(storage)
    expect(useSetupStore().open).toBe(true)
    expect(storage.data[SETTINGS_KEY]).toBeUndefined()
  })

  it('saves a change and restores it on the next launch', async () => {
    const storage = memoryStorage()
    const first = mount(storage)
    const setup = useSetupStore()
    setup.chooseMethod('scene')
    setup.chooseDepthModel('da2')
    setup.finish()
    first.liveEnabled.value = true
    first.cameraDeviceId.value = 'usb-cam'
    useCaptureStore().setMarkerless(true)
    useCaptureStore().setHandheldPreset('room')
    await nextTick()
    expect(saved(storage).backendOverride).toBe('depth-anything-3')
    first.scope.stop()

    setActivePinia(createPinia())
    const second = mount(storage)
    const capture = useCaptureStore()
    expect(useSetupStore().method).toBe('scene')
    expect(useSetupStore().open).toBe(false)
    expect(capture.depthModel).toBe('da2')
    expect(capture.markerless).toBe(true)
    expect(capture.handheldPreset).toBe('room')
    // The scene method always moves the camera: the lock comes back with it.
    expect(capture.effectiveMotion).toBe('camera')
    expect(second.liveEnabled.value).toBe(true)
    expect(second.result.savedCameraDeviceId).toBe('usb-cam')
  })

  it('remembers the last camera after it is stopped', async () => {
    const storage = memoryStorage()
    const run = mount(storage)
    run.cameraDeviceId.value = 'usb-cam'
    await nextTick()
    run.cameraDeviceId.value = null
    useSetupStore().finish()
    await nextTick()
    expect(saved(storage).cameraDeviceId).toBe('usb-cam')
  })

  it('drops a saved model pin the engine no longer offers', async () => {
    const storage = memoryStorage({
      [SETTINGS_KEY]: encodeSettings({
        setupDone: true,
        scanner: 'webcam',
        ciclopMode: 'turntable',
        depthMode: 'live',
        presetId: 'object-scan',
        backendOverride: 'retired-model',
        qualityOverride: null,
        colorOverride: null,
        checkpointOverride: null,
        device: 'auto',
        output: 'mesh',
        motion: 'camera',
        depthModel: 'auto',
        markerless: false,
        cameraRotation: 0,
        handheldPreset: 'person',
        liveEnabled: false,
        cameraDeviceId: null,
        refinePoses: true,
        splat: 'auto',
        photogrammetry: { engine: 'auto', detail: 'medium', depth: 'auto' },
      }),
    })
    mount(storage)
    const capture = useCaptureStore()
    expect(capture.backendOverride).toBe('retired-model')
    useEngineStore().backends = [{ id: 'depth-anything-v2-walk', label: 'Object scan' }] as never
    await nextTick()
    expect(capture.backendOverride).toBeNull()
  })
})
