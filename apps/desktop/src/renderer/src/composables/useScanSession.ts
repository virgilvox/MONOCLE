/**
 * The scan session's actions: start and stop a scan, the empty-scene and
 * placement steps of a turned-object scan, manual frames, import, and
 * reconstruction. App.vue creates one session and provides it; the panels
 * inject it, so the order of operations lives here once instead of in the
 * template's event wiring.
 */

import { computed, inject, provide, type InjectionKey, type Ref } from 'vue'
import { useCamera } from './useCamera'
import { useCaptureLoop } from './useCaptureLoop'
import { useCaptureStore } from '../stores/capture'
import { useEngineStore } from '../stores/engine'

export interface ScanSessionOptions {
  camera: ReturnType<typeof useCamera>
  /** Grab the current camera frame as an encoded image. */
  grab: () => Promise<ImageBitmap | null>
  /** Bring the camera view forward (a new scan clears the old preview). */
  showCamera: () => void
  liveEnabled: Ref<boolean>
  canLive: Ref<boolean>
  startLive: () => void
  stopLive: () => void
}

export function createScanSession(options: ScanSessionOptions) {
  const capture = useCaptureStore()
  const engine = useEngineStore()

  const loop = useCaptureLoop({ grab: options.grab, onSingleFrameDone: stopScan })

  const canReconstruct = computed(
    () =>
      engine.status === 'ready' &&
      !capture.reconstructing &&
      (capture.captureStrategy === 'synthetic' || capture.frameCount > 0),
  )

  async function startCamera(deviceId: string | undefined): Promise<void> {
    await window.api.requestCameraAccess()
    await options.camera.start(deviceId)
  }

  // True while a scan is starting or stopping. beginScan awaits the main
  // process before `scanning` flips, so a quick second click used to start a
  // second session and a second capture timer that could never be cleared.
  let toggleBusy = false

  async function toggleScan(): Promise<void> {
    if (toggleBusy) return
    toggleBusy = true
    try {
      if (capture.scanning) await stopScan()
      else await beginScan()
    } finally {
      toggleBusy = false
    }
  }

  async function beginScan(): Promise<void> {
    loop.resetGate()
    options.showCamera()
    await capture.beginScan()
    // A turn-the-object scan first captures the empty scene.
    if (!capture.needsEmptyScene) startCapturing()
  }

  function startCapturing(): void {
    // The camera stays on screen with the live mesh as an inset over it.
    if (options.liveEnabled.value && options.canLive.value) options.startLive()
    loop.startLoop()
  }

  async function captureEmptyScene(): Promise<void> {
    // Capture then waits for objectPlaced, so the user's hands putting the
    // object back are never kept as frames.
    await loop.captureEmptyScene()
  }

  function objectPlaced(): void {
    if (!capture.needsPlacement) return
    capture.confirmPlacement()
    startCapturing()
  }

  function skipEmptyScene(): void {
    if (!capture.needsEmptyScene) return
    capture.skipEmptyScene()
    startCapturing()
  }

  async function stopScan(): Promise<void> {
    loop.stopLoop()
    options.stopLive()
    await capture.endScan()
  }

  async function captureFrame(): Promise<void> {
    await loop.grabFrame(true)
  }

  async function reconstruct(): Promise<void> {
    // Clear the previous run's progress so the bar starts empty, not at 100%.
    engine.resetProgress()
    await capture.runReconstruction()
  }

  async function runSynthetic(): Promise<void> {
    // The pipeline self-test: no camera, a known mesh, the user's settings untouched.
    engine.resetProgress()
    await capture.runSyntheticTest()
  }

  async function importMedia(): Promise<void> {
    engine.resetProgress()
    await capture.importMedia()
  }

  async function cancelReconstruct(): Promise<void> {
    await capture.cancelReconstruction()
  }

  /** Leave a finished result and go back to scanning. */
  function newScan(): void {
    capture.clearResult()
    options.showCamera()
  }

  function dispose(): void {
    loop.stopLoop()
    options.stopLive()
  }

  return {
    gateReason: loop.gateReason,
    gateSharpness: loop.gateSharpness,
    capturingEmptyScene: loop.capturingEmptyScene,
    canReconstruct,
    startCamera,
    toggleScan,
    captureEmptyScene,
    objectPlaced,
    skipEmptyScene,
    stopScan,
    captureFrame,
    reconstruct,
    runSynthetic,
    importMedia,
    cancelReconstruct,
    newScan,
    dispose,
  }
}

export type ScanSession = ReturnType<typeof createScanSession>

const KEY: InjectionKey<ScanSession> = Symbol('scan-session')

export function provideScanSession(session: ScanSession): void {
  provide(KEY, session)
}

export function useScanSession(): ScanSession {
  const session = inject(KEY)
  if (!session) throw new Error('useScanSession needs a session provided by App.vue')
  return session
}
