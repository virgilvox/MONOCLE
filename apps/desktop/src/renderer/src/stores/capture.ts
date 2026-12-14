import { defineStore } from 'pinia'
import { computed } from 'vue'
import { reconstructFailure, type ErrorContext } from '../lib/errors'
import { importFrameBudget, scanRequest, syntheticRequest } from '../lib/reconstructRequest'
import { useCaptureResult } from './captureResult'
import { useCaptureSession } from './captureSession'
import { useScanSettings } from './captureSettings'
import { useCiclopStore } from './ciclop'
import type { MediaKind } from '../../../shared/ipc'

export { CICLOP_LASER_BACKEND } from '../lib/reconstructRequest'

/**
 * Holds the current capture session: the chosen preset, an optional backend
 * override, how many keyframes have been staged, and the reconstruction result
 * with the artifact bytes loaded for the 3D preview.
 *
 * The state lives in three slices: the scan settings (captureSettings), the
 * capture session (captureSession), and the reconstruct job with its result
 * (captureResult). This file wires them together and holds the flows that span
 * them: starting a scan, reconstructing, and importing media.
 */
export const useCaptureStore = defineStore('capture', () => {
  const session = useCaptureSession()
  const settings = useScanSettings(session.scanning)
  const outcome = useCaptureResult()

  /** A capture or a result the user has not saved: quitting would lose it. */
  const hasUnsavedWork = computed(
    () =>
      (session.scanning.value || session.hasCapture.value || outcome.result.value !== null) &&
      outcome.savedPath.value === null,
  )

  /** Throw away the scan in progress: end its session and clear what it
   * staged, back to the Start scan state. */
  async function discardScan(): Promise<void> {
    await session.endScan()
    session.resetCapture(settings.effectiveMotion.value)
  }

  /** Open a capture session in the main process and start scanning. Clears the
   * previous reconstruction so a new scan starts from a clean slate instead of
   * leaving the old mesh in the preview and the workflow reading as finished. */
  async function beginScan(): Promise<void> {
    session.resetCapture(settings.effectiveMotion.value)
    outcome.clearResult()
    await session.openSession()
  }

  /** Run a reconstruction on the sidecar with the active preset's settings.
   * The context only shapes the advice when it fails. */
  async function runReconstruction(context: ErrorContext = {}): Promise<void> {
    await outcome.reconstructWith(
      scanRequest(
        {
          backend: settings.effectiveBackend.value,
          quality: settings.quality.value,
          color: settings.color.value,
          checkpoint: settings.effectiveCheckpoint.value,
          device: settings.device.value,
          output: settings.effectiveOutput.value,
          depthModel: settings.depthModel.value,
          markerless: settings.markerless.value,
          refinePoses: settings.refinePoses.value,
          splat: settings.effectiveSplat.value,
          photogrammetry: settings.photogrammetry.value,
        },
        { sessionId: session.sessionId.value, motion: session.sessionMotion.value },
        () => useCiclopStore().scanOptions,
      ),
      context,
    )
  }

  /**
   * The pipeline smoke test: build the known synthetic mesh without a camera.
   * It is a one-shot request and deliberately leaves the preset and every
   * advanced override alone, so running a diagnostic never rewrites the
   * user's scan settings.
   */
  async function runSyntheticTest(): Promise<void> {
    await outcome.reconstructWith(syntheticRequest(settings.quality.value, settings.device.value))
  }

  /**
   * Reconstruct from a dropped-in video or image folder. Prompts for the source,
   * has the sidecar ingest it into a fresh session's frames (choosing sharp,
   * well-spread keyframes), then reconstructs with the active preset's backend.
   * The keyframe budget follows the preset's target (one frame for the snapshot
   * preset, up to a multi-view cap otherwise). Resolves true when a run started.
   */
  async function importMedia(kind: MediaKind, maxFrames?: number): Promise<boolean> {
    const chosen = await window.api.chooseMedia(kind)
    if (!chosen) return false

    outcome.importing.value = true
    outcome.reconstructError.value = null
    let staged: { sessionId: string; frameCount: number }
    try {
      staged = await window.api.sidecar.prepareMedia({
        token: chosen.token,
        maxFrames: importFrameBudget(maxFrames, settings.targetFrames.value),
      })
    } catch (cause) {
      // The earlier capture is untouched, so it can still be rebuilt.
      outcome.reconstructError.value = reconstructFailure(cause)
      return false
    } finally {
      outcome.importing.value = false
    }

    // Only a successful import replaces the earlier capture and result.
    session.resetCapture('camera', staged.frameCount)
    outcome.dropResult()
    session.adoptSession(staged.sessionId)

    await runReconstruction()
    return true
  }

  return {
    // Scan settings.
    presetId: settings.presetId,
    backendOverride: settings.backendOverride,
    qualityOverride: settings.qualityOverride,
    colorOverride: settings.colorOverride,
    checkpointOverride: settings.checkpointOverride,
    recommendedBackend: settings.recommendedBackend,
    device: settings.device,
    output: settings.output,
    motion: settings.motion,
    motionLock: settings.motionLock,
    backendLock: settings.backendLock,
    depthModel: settings.depthModel,
    markerless: settings.markerless,
    cameraRotation: settings.cameraRotation,
    handheldPreset: settings.handheldPreset,
    refinePoses: settings.refinePoses,
    splat: settings.splat,
    photogrammetry: settings.photogrammetry,
    activePreset: settings.activePreset,
    captureStrategy: settings.captureStrategy,
    quality: settings.quality,
    color: settings.color,
    targetFrames: settings.targetFrames,
    usesMotion: settings.usesMotion,
    effectiveMotion: settings.effectiveMotion,
    defaultBackend: settings.defaultBackend,
    effectiveBackend: settings.effectiveBackend,
    effectiveCheckpoint: settings.effectiveCheckpoint,
    usesCheckpoint: settings.usesCheckpoint,
    supportsRichOutput: settings.supportsRichOutput,
    effectiveOutput: settings.effectiveOutput,
    effectiveSplat: settings.effectiveSplat,
    hasOverrides: settings.hasOverrides,
    usesCamera: settings.usesCamera,
    selectPreset: settings.selectPreset,
    setMotion: settings.setMotion,
    setMotionLock: settings.setMotionLock,
    setBackendLock: settings.setBackendLock,
    setDepthModel: settings.setDepthModel,
    setMarkerless: settings.setMarkerless,
    setHandheldPreset: settings.setHandheldPreset,
    setRefinePoses: settings.setRefinePoses,
    setSplat: settings.setSplat,
    setPhotogrammetry: settings.setPhotogrammetry,
    setBackendOverride: settings.setBackendOverride,
    setQualityOverride: settings.setQualityOverride,
    setColorOverride: settings.setColorOverride,
    setCheckpointOverride: settings.setCheckpointOverride,
    setRecommendedBackend: settings.setRecommendedBackend,
    setDevice: settings.setDevice,
    setOutput: settings.setOutput,
    resetOverrides: settings.resetOverrides,

    // Capture session.
    sessionMotion: session.sessionMotion,
    discardScan,
    frameCount: session.frameCount,
    laserStepCount: session.laserStepCount,
    backgroundCount: session.backgroundCount,
    scanning: session.scanning,
    sessionId: session.sessionId,
    needsEmptyScene: session.needsEmptyScene,
    needsPlacement: session.needsPlacement,
    hasCapture: session.hasCapture,
    skipEmptyScene: session.skipEmptyScene,
    confirmPlacement: session.confirmPlacement,
    endScan: session.endScan,
    stageFrame: session.stageFrame,
    stageBackground: session.stageBackground,
    stageLaserStep: session.stageLaserStep,
    stageIntrinsics: session.stageIntrinsics,
    stageTurntable: session.stageTurntable,
    stageFusedMesh: session.stageFusedMesh,
    stageDepthTurntable: session.stageDepthTurntable,
    stageDepthHandheld: session.stageDepthHandheld,
    fusedMeshStaged: session.fusedMeshStaged,

    // Reconstruct job and result.
    reconstructing: outcome.reconstructing,
    importing: outcome.importing,
    result: outcome.result,
    reconstructError: outcome.reconstructError,
    meshData: outcome.meshData,
    meshFormat: outcome.meshFormat,
    savedPath: outcome.savedPath,
    clearResult: outcome.clearResult,
    cancelReconstruction: outcome.cancelReconstruction,
    saveArtifact: outcome.saveArtifact,
    reveal: outcome.reveal,

    // Flows across the slices.
    hasUnsavedWork,
    beginScan,
    runReconstruction,
    runSyntheticTest,
    importMedia,
  }
})
