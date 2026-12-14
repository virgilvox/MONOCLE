/**
 * Remember the user's settings between launches. Reads them once, applies
 * them to the stores, then saves whenever one changes. Storage is the
 * renderer's localStorage, which Electron keeps in the app's data folder.
 */

import { computed, ref, watch, type Ref } from 'vue'
import {
  decodeSettings,
  encodeSettings,
  SETTINGS_KEY,
  type SavedSettings,
} from '../lib/settingsCodec'
import { useCaptureStore } from '../stores/capture'
import { useEngineStore } from '../stores/engine'
import { useSetupStore } from '../stores/setup'

export type SettingsStorage = Pick<Storage, 'getItem' | 'setItem'>

export interface PersistOptions {
  liveEnabled: Ref<boolean>
  /** The camera in use; saved so the next launch can start it again. */
  cameraDeviceId: Ref<string | null>
  storage?: SettingsStorage
}

export function usePersistedSettings(options: PersistOptions) {
  const storage = options.storage ?? window.localStorage
  const capture = useCaptureStore()
  const setup = useSetupStore()
  const engine = useEngineStore()

  let saved: Partial<SavedSettings> = {}
  try {
    saved = decodeSettings(storage.getItem(SETTINGS_KEY))
  } catch {
    // Storage unavailable: run on defaults, and saving below fails quietly too.
  }

  // The preset first: choosing one resets the overrides, so they come after.
  if (saved.presetId !== undefined) capture.presetId = saved.presetId
  if (saved.backendOverride !== undefined) capture.backendOverride = saved.backendOverride
  if (saved.qualityOverride !== undefined) capture.qualityOverride = saved.qualityOverride
  if (saved.colorOverride !== undefined) capture.colorOverride = saved.colorOverride
  if (saved.checkpointOverride !== undefined) capture.checkpointOverride = saved.checkpointOverride
  if (saved.device !== undefined) capture.device = saved.device
  if (saved.output !== undefined) capture.output = saved.output
  if (saved.motion !== undefined) capture.motion = saved.motion
  if (saved.depthModel !== undefined) capture.depthModel = saved.depthModel
  if (saved.markerless !== undefined) capture.markerless = saved.markerless
  if (saved.cameraRotation !== undefined) capture.cameraRotation = saved.cameraRotation
  if (saved.handheldPreset !== undefined) capture.handheldPreset = saved.handheldPreset
  if (saved.refinePoses !== undefined) capture.refinePoses = saved.refinePoses
  if (saved.splat !== undefined) capture.splat = saved.splat
  if (saved.photogrammetry !== undefined) capture.photogrammetry = saved.photogrammetry
  if (saved.scanner !== undefined) setup.scanner = saved.scanner
  if (saved.ciclopMode !== undefined) setup.ciclopMode = saved.ciclopMode
  if (saved.depthMode !== undefined) setup.depthMode = saved.depthMode
  if (saved.setupDone !== undefined) setup.setupDone = saved.setupDone
  if (saved.liveEnabled !== undefined) options.liveEnabled.value = saved.liveEnabled
  setup.reapply()
  // A first launch opens the setup.
  if (!setup.setupDone) setup.open = true

  // The last camera used. Kept while the camera is stopped, so a stop does
  // not forget which one to start next time.
  const lastCamera = ref<string | null>(saved.cameraDeviceId ?? null)
  watch(options.cameraDeviceId, (id) => {
    if (id) lastCamera.value = id
  })

  // A saved model pin the engine no longer offers would fail every scan.
  watch(
    () => engine.backends,
    (backends) => {
      const pin = capture.backendOverride
      if (pin && backends.length > 0 && !backends.some((b) => b.id === pin)) {
        capture.setBackendOverride(null)
      }
    },
  )

  const snapshot = computed<SavedSettings>(() => {
    return {
      setupDone: setup.setupDone,
      scanner: setup.scanner,
      ciclopMode: setup.ciclopMode,
      depthMode: setup.depthMode,
      presetId: capture.presetId,
      backendOverride: capture.backendOverride,
      qualityOverride: capture.qualityOverride,
      colorOverride: capture.colorOverride,
      checkpointOverride: capture.checkpointOverride,
      device: capture.device,
      output: capture.output,
      motion: capture.motion,
      depthModel: capture.depthModel,
      markerless: capture.markerless,
      cameraRotation: capture.cameraRotation,
      handheldPreset: capture.handheldPreset,
      refinePoses: capture.refinePoses,
      splat: capture.splat,
      photogrammetry: { ...capture.photogrammetry },
      liveEnabled: options.liveEnabled.value,
      cameraDeviceId: lastCamera.value,
    }
  })

  watch(
    snapshot,
    (settings) => {
      try {
        storage.setItem(SETTINGS_KEY, encodeSettings(settings))
      } catch {
        // A full or blocked storage loses the save, not the session.
      }
    },
    { deep: true },
  )

  return { savedCameraDeviceId: saved.cameraDeviceId ?? null }
}
