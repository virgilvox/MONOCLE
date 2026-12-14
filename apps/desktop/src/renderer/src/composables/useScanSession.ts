/**
 * The scan session's actions: start and stop a scan, the empty-scene and
 * placement steps of a turned-object scan, manual frames, import, and
 * reconstruction. App.vue creates one session and provides it; the panels
 * inject it, so the order of operations lives here once instead of in the
 * template's event wiring.
 */

import type { ScanPreset } from '@monoclejs/fusion'
import { computed, inject, provide, type InjectionKey, type Ref } from 'vue'
import { useCamera } from './useCamera'
import { useCaptureLoop } from './useCaptureLoop'
import type { CiclopRun } from './useCiclopRun'
import type { HandheldScan } from './useHandheldScan'
import type { MediaKind } from '../../../shared/ipc'
import type { CiclopMode } from '../lib/methods'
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
  /** The Ciclop's runs, and which one the chosen method uses (null: none). */
  ciclop?: { run: CiclopRun; mode: () => CiclopMode | null }
  /** The capture size the scanner wants, when it is not the default. */
  cameraSize?: () => { width: number; height: number } | undefined
  /** The camera the scanner should use when none was picked, if any. */
  preferredCamera?: () => string | undefined
  /**
   * A hand-held depth scan, whether the chosen method runs one (the depth
   * camera held in the hand, with markerless tracking on), and its preset.
   */
  handheld?: { scan: HandheldScan; active: () => boolean; preset: () => ScanPreset }
}

export function createScanSession(options: ScanSessionOptions) {
  const capture = useCaptureStore()
  const engine = useEngineStore()

  const handheldActive = (): boolean => options.handheld?.active() ?? false

  const loop = useCaptureLoop({ grab: options.grab, onSingleFrameDone: stopScan })

  const canReconstruct = computed(
    () =>
      engine.status === 'ready' &&
      !capture.reconstructing &&
      (capture.captureStrategy === 'synthetic' || capture.hasCapture),
  )

  const ciclopMode = (): CiclopMode | null => options.ciclop?.mode() ?? null

  async function startCamera(deviceId: string | undefined): Promise<void> {
    // A denial needs no check here: start then fails with NotAllowedError,
    // which the camera turns into the privacy settings message.
    await window.api.requestCameraAccess()
    await options.camera.start(deviceId ?? options.preferredCamera?.(), options.cameraSize?.())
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
    if (handheldActive() && options.handheld) {
      // The depth camera tracks itself against what it has fused: no empty
      // scene. The scan runs until the user finishes it.
      capture.skipEmptyScene()
      if (!(await options.handheld.scan.begin(options.handheld.preset()))) await stopScan()
      return
    }
    if (ciclopMode() === 'laser') {
      // A laser scan needs no empty scene: the lasers find the object.
      capture.skipEmptyScene()
      void ciclopLaserScan()
      return
    }
    if (ciclopMode() === 'depth') {
      // Nor does the depth camera: only what stands over the platform is fused.
      capture.skipEmptyScene()
      void ciclopDepthScan()
      return
    }
    // A turn-the-object scan first captures the empty scene.
    if (!capture.needsEmptyScene) startCapturing()
  }

  function startCapturing(): void {
    // Photogrammetry and Depth Anything on the Ciclop take the same photos
    // as the turntable mode; only the model built from them differs.
    const mode = ciclopMode()
    if (mode === 'turntable' || mode === 'photogrammetry' || mode === 'depth-anything') {
      void ciclopTurntable()
      return
    }
    // The camera stays on screen with the live mesh as an inset over it.
    if (options.liveEnabled.value && options.canLive.value) options.startLive()
    loop.startLoop()
  }

  /** The Ciclop turns the object through its views, one frame each, and the
   * scan ends on its own; a failure keeps the frames taken so far. */
  async function ciclopTurntable(): Promise<void> {
    // Without the angle record the sidecar builds from depth, not outlines.
    await options.ciclop?.run.runTurntable({ angles: options.ciclop.mode() !== 'depth-anything' })
    if (capture.scanning) await stopScan()
  }

  async function ciclopLaserScan(): Promise<void> {
    await options.ciclop?.run.runLaserScan()
    if (capture.scanning) await stopScan()
  }

  /** The depth camera on the turntable: fused stop by stop in the app, and
   * the surface staged when the turn is done. */
  async function ciclopDepthScan(): Promise<void> {
    await options.ciclop?.run.runDepthTurntable()
    if (capture.scanning) await stopScan()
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
    options.ciclop?.run.cancel()
    loop.stopLoop()
    options.stopLive()
    // A hand-held scan stages what it fused while the session is still open.
    await options.handheld?.scan.finish()
    await capture.endScan()
  }

  /** Stop a webcam scan and throw its frames away. */
  async function discardScan(): Promise<void> {
    loop.stopLoop()
    options.stopLive()
    await capture.discardScan()
  }

  async function captureFrame(): Promise<void> {
    await loop.grabFrame(true)
  }

  async function reconstruct(): Promise<void> {
    // Clear the previous run's progress so the bar starts empty, not at 100%.
    engine.resetProgress()
    await capture.runReconstruction({ onTurntable: Boolean(options.ciclop?.mode()) })
  }

  async function runSynthetic(): Promise<void> {
    // The pipeline self-test: no camera, a known mesh, the user's settings untouched.
    engine.resetProgress()
    await capture.runSyntheticTest()
  }

  async function importMedia(kind: MediaKind): Promise<void> {
    engine.resetProgress()
    await capture.importMedia(kind)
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
    options.ciclop?.run.cancel()
    options.handheld?.scan.cancel()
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
    discardScan,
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
