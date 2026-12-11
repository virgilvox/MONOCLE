import type { DepthModel } from '@monoclejs/protocol'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import {
  currentMethod,
  methodInfo,
  settingsFor,
  type CiclopMode,
  type DepthCameraMode,
  type MethodId,
  type ScannerKind,
} from '../lib/methods'
import { useCaptureStore } from './capture'

/**
 * What the user scans with and whether they have been through the first-run
 * setup. The method itself is read back from the capture settings
 * (lib/methods currentMethod), so it always names what will run.
 */
export const useSetupStore = defineStore('setup', () => {
  const capture = useCaptureStore()

  const scanner = ref<ScannerKind>('webcam')
  const ciclopMode = ref<CiclopMode>('turntable')
  const depthMode = ref<DepthCameraMode>('live')
  /** The user has finished the first-run setup at least once. */
  const setupDone = ref(false)
  /** The setup panel is open (first run, or reopened from Settings). */
  const open = ref(false)

  const method = computed<MethodId>(() =>
    currentMethod({
      scanner: scanner.value,
      ciclopMode: ciclopMode.value,
      depthMode: depthMode.value,
      presetId: capture.presetId,
      effectiveBackend: capture.effectiveBackend,
    }),
  )

  /** The Ciclop mode in use, or null when the scanner is not a Ciclop. */
  const activeCiclopMode = computed<CiclopMode | null>(() =>
    scanner.value === 'ciclop' ? ciclopMode.value : null,
  )

  /** True when a depth sensor plugged in is the scanner. */
  const liveDepthCamera = computed(
    () => scanner.value === 'depth-camera' && depthMode.value === 'live',
  )

  /** Switch hardware. Picks that hardware's first method, so the scan
   * settings never describe a method the hardware does not have. */
  function chooseScanner(kind: ScannerKind): void {
    if (capture.scanning) return
    scanner.value = kind
    if (kind === 'webcam') chooseMethod('object')
    else if (kind === 'ciclop')
      chooseMethod(ciclopMode.value === 'laser' ? 'ciclop-laser' : 'ciclop-turntable')
    else chooseMethod(depthMode.value === 'import' ? 'depth-import' : 'depth-live')
  }

  /** Apply a method's scan settings. */
  function chooseMethod(id: MethodId): void {
    if (capture.scanning) return
    const info = methodInfo(id)
    scanner.value = info.scanner
    if (id === 'ciclop-laser') ciclopMode.value = 'laser'
    if (id === 'ciclop-turntable') ciclopMode.value = 'turntable'
    if (id === 'depth-live') depthMode.value = 'live'
    if (id === 'depth-import') depthMode.value = 'import'
    const settings = settingsFor(id)
    if (capture.presetId !== settings.presetId) capture.selectPreset(settings.presetId)
    if (settings.backendOverride !== undefined) capture.setBackendOverride(settings.backendOverride)
    capture.setMotionLock(settings.motionLock)
    capture.setBackendLock(settings.backendLock)
  }

  function chooseDepthModel(model: DepthModel): void {
    capture.setDepthModel(model)
  }

  /** Re-derive the method's locks after settings are restored from disk. */
  function reapply(): void {
    const settings = settingsFor(method.value)
    capture.setMotionLock(settings.motionLock)
    capture.setBackendLock(settings.backendLock)
    // Settings saved before the lock existed pinned the laser backend as an
    // override, where Reset would have cleared it; the lock holds it now.
    if (capture.backendOverride === 'ciclop-laser') capture.setBackendOverride(null)
  }

  function finish(): void {
    setupDone.value = true
    open.value = false
  }

  function reopen(): void {
    open.value = true
  }

  return {
    scanner,
    ciclopMode,
    depthMode,
    setupDone,
    open,
    method,
    activeCiclopMode,
    liveDepthCamera,
    chooseScanner,
    chooseMethod,
    chooseDepthModel,
    reapply,
    finish,
    reopen,
  }
})
