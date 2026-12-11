import type {
  CaptureMotion,
  DepthModel,
  ReconstructDevice,
  ReconstructOutput,
  ReconstructResult,
} from '@monoclejs/protocol'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { humanReconstructError, isCancelError, type ErrorContext } from '../lib/errors'
import { formatFromPath, type MeshFormat } from '../lib/meshFormat'
import { coerceOutput, DA3_BACKEND, GAUSSIAN_CHECKPOINT } from '../lib/outputs'
import { DEFAULT_PRESET, SCAN_PRESETS, type Quality } from '../lib/presets'
import { resolveScanBackend } from '../lib/scanEngine'
import { useCiclopStore } from './ciclop'
import { useEngineStore } from './engine'
import type { MediaKind, ReconstructRequest } from '../../../shared/ipc'

/** The dependency-free backend the pipeline smoke test runs. */
const SYNTHETIC_BACKEND = 'synthetic'
/** The Ciclop laser scan: no model, the scanner's own triangulation. */
export const CICLOP_LASER_BACKEND = 'ciclop-laser'

/**
 * Holds the current capture session: the chosen preset, an optional backend
 * override, how many keyframes have been staged, and the reconstruction result
 * with the artifact bytes loaded for the 3D preview.
 */
export const useCaptureStore = defineStore('capture', () => {
  const presetId = ref<string>(DEFAULT_PRESET.id)
  // Advanced overrides. Null means "follow the preset"; a value pins that
  // setting regardless of the preset, so a user can trade speed for detail or
  // force a specific backend without leaving their chosen outcome.
  const backendOverride = ref<string | null>(null)
  const qualityOverride = ref<Quality | null>(null)
  const colorOverride = ref<boolean | null>(null)
  const checkpointOverride = ref<string | null>(null)
  // The adaptive default method, set from the machine profile. It stands in for
  // the preset's own backend so the simple UI picks a good model without the user
  // choosing one; an explicit backendOverride still wins over it.
  const recommendedBackend = ref<string | null>(DEFAULT_PRESET.backend)
  // Standalone reconstruction settings (not preset-scoped): the heavy-path
  // compute device and the output product. They persist across preset changes
  // because they express user intent, not an outcome.
  const device = ref<ReconstructDevice>('auto')
  const output = ref<ReconstructOutput>('mesh')
  // What the user says will move during an Object scan. Their choice per scan:
  // the app never guesses it.
  const motion = ref<CaptureMotion>('camera')
  // What moves when the method decides it (a room scan always moves the
  // camera, a Ciclop turntable always turns the object). Null: the user picks.
  const motionLock = ref<CaptureMotion | null>(null)
  /** The backend the chosen method runs regardless of Settings (lib/methods). */
  const backendLock = ref<string | null>(null)
  // The Object scan's depth model for a moving camera. Automatic picks Depth
  // Anything 3 on a GPU; a turned object always runs V2.
  const depthModel = ref<DepthModel>('auto')
  // What moved while the current session's frames were taken. Fixed when the
  // session starts, so changing the choice afterwards cannot send frames to the
  // wrong engine; imported media has no empty scene, so it is always 'camera'.
  const sessionMotion = ref<CaptureMotion>('camera')
  const frameCount = ref(0)
  // Turntable steps of a Ciclop laser scan staged so far (stripes, not frames).
  const laserStepCount = ref(0)
  // Empty-scene images staged for a turn-the-object scan.
  const backgroundCount = ref(0)
  // The user skipped the empty scene (the object was already in place). The
  // sidecar then masks the object with a model instead of the difference.
  const emptySceneSkipped = ref(false)
  // The user has put the object back after the empty scene and said so.
  // Frames are kept only from then on, so placing the object is never scanned.
  const objectPlaced = ref(false)
  const scanning = ref(false)
  const sessionId = ref<string | null>(null)

  const reconstructing = ref(false)
  const importing = ref(false)
  const result = ref<ReconstructResult | null>(null)
  const reconstructError = ref<string | null>(null)
  const meshData = ref<Uint8Array | null>(null)
  const meshFormat = ref<MeshFormat>('stl')
  const savedPath = ref<string | null>(null)

  const activePreset = computed(
    () => SCAN_PRESETS.find((p) => p.id === presetId.value) ?? DEFAULT_PRESET,
  )
  const captureStrategy = computed(() => activePreset.value.captureStrategy)
  const quality = computed(() => qualityOverride.value ?? activePreset.value.quality)
  const color = computed(() => colorOverride.value ?? activePreset.value.color)
  const targetFrames = computed(() => activePreset.value.targetFrames)
  /** True when the user is asked what moves: multi-view scans whose method
   * does not decide it. */
  const usesMotion = computed(
    () => captureStrategy.value === 'multi-view' && motionLock.value === null,
  )
  /** The motion a scan started now would capture with. */
  const effectiveMotion = computed<CaptureMotion>(() => {
    if (captureStrategy.value !== 'multi-view') return 'camera'
    return motionLock.value ?? motion.value
  })
  /** The backend that stands for "no override". The machine's recommendation only
   * substitutes for a preset whose own backend is itself an adaptive multi-view
   * reconstruction; a purpose-pinned preset (snapshot, synthetic) keeps its
   * backend so the recommendation can never run the wrong model. The resolution
   * rule lives in lib/scanEngine so the preset cards show the same answer. */
  const defaultBackend = computed(() =>
    resolveScanBackend(
      activePreset.value.backend,
      null,
      recommendedBackend.value,
      effectiveMotion.value,
    ),
  )
  const effectiveBackend = computed(
    () => backendLock.value ?? backendOverride.value ?? defaultBackend.value,
  )
  /** The DA3 checkpoint size, defaulting to the Apache-2.0 base. */
  const effectiveCheckpoint = computed(() => checkpointOverride.value ?? 'base')
  /** True when the selected backend is Depth Anything 3, which has sizes. */
  const usesCheckpoint = computed(() => effectiveBackend.value === DA3_BACKEND)
  /** True when the backend can emit the rich outputs (point cloud, splat, COLMAP). */
  const supportsRichOutput = computed(() => effectiveBackend.value === DA3_BACKEND)
  /** The output actually sent: coerced to mesh when the backend or checkpoint
   * cannot produce the chosen rich product, so a stale gaussian pick never
   * reaches the sidecar. */
  const effectiveOutput = computed(() =>
    coerceOutput(effectiveBackend.value, output.value, effectiveCheckpoint.value),
  )
  /** True when the current selection can actually produce a Gaussian splat: DA3
   * with the giant checkpoint. Drives the output selector's enabled state. */
  const canGaussian = computed(
    () => supportsRichOutput.value && effectiveCheckpoint.value === GAUSSIAN_CHECKPOINT,
  )
  /** True when any advanced setting departs from the preset defaults. */
  const hasOverrides = computed(
    () =>
      backendOverride.value !== null ||
      qualityOverride.value !== null ||
      colorOverride.value !== null ||
      checkpointOverride.value !== null,
  )

  /** True when the preset actually captures frames from the camera. */
  const usesCamera = computed(() => captureStrategy.value !== 'synthetic')
  /** True while a turn-the-object scan still needs its empty-scene images. */
  const needsEmptyScene = computed(
    () =>
      scanning.value &&
      sessionMotion.value === 'object' &&
      backgroundCount.value === 0 &&
      !emptySceneSkipped.value,
  )

  /** True after the empty scene, while the user puts the object in place. */
  const needsPlacement = computed(
    () =>
      scanning.value &&
      sessionMotion.value === 'object' &&
      backgroundCount.value > 0 &&
      !objectPlaced.value,
  )

  /** Go on without the empty scene. Only while it is being asked for. The
   * object is already in place, so capture can start right away. */
  function skipEmptyScene(): void {
    if (!needsEmptyScene.value) return
    emptySceneSkipped.value = true
    objectPlaced.value = true
  }

  /** The object is back in place after the empty scene: start keeping frames. */
  function confirmPlacement(): void {
    if (needsPlacement.value) objectPlaced.value = true
  }

  function selectPreset(id: string): void {
    if (scanning.value) return
    presetId.value = id
    resetOverrides()
  }

  /** Choose what moves during the scan. No-op while scanning. */
  function setMotion(next: CaptureMotion): void {
    if (scanning.value) return
    motion.value = next
  }

  /** Let the method decide what moves (null hands the choice back). */
  function setMotionLock(next: CaptureMotion | null): void {
    if (scanning.value) return
    motionLock.value = next
  }

  /** Let the method fix the backend (null hands it back to Settings). */
  function setBackendLock(next: string | null): void {
    if (scanning.value) return
    backendLock.value = next
  }

  function setDepthModel(next: DepthModel): void {
    depthModel.value = next
  }

  function setBackendOverride(id: string | null): void {
    backendOverride.value = id
  }

  function setQualityOverride(quality: Quality | null): void {
    qualityOverride.value = quality
  }

  function setColorOverride(color: boolean | null): void {
    colorOverride.value = color
  }

  function setCheckpointOverride(checkpoint: string | null): void {
    checkpointOverride.value = checkpoint
  }

  /** Set the adaptive default method (from the machine profile). Leaves an
   * explicit backend override untouched, so a user's pin always wins. */
  function setRecommendedBackend(id: string): void {
    recommendedBackend.value = id
  }

  function setDevice(next: ReconstructDevice): void {
    device.value = next
  }

  function setOutput(next: ReconstructOutput): void {
    output.value = next
  }

  /** Drop every advanced override back to the preset defaults. No-op while
   * scanning, so the settings a capture is running against cannot change. */
  function resetOverrides(): void {
    if (scanning.value) return
    backendOverride.value = null
    qualityOverride.value = null
    colorOverride.value = null
    checkpointOverride.value = null
  }

  /** Open a capture session in the main process and start scanning. Clears the
   * previous reconstruction so a new scan starts from a clean slate instead of
   * leaving the old mesh in the preview and the workflow reading as finished. */
  async function beginScan(): Promise<void> {
    frameCount.value = 0
    laserStepCount.value = 0
    backgroundCount.value = 0
    emptySceneSkipped.value = false
    objectPlaced.value = false
    sessionMotion.value = effectiveMotion.value
    result.value = null
    meshData.value = null
    meshFormat.value = 'stl'
    savedPath.value = null
    reconstructError.value = null
    const replaced = sessionId.value
    sessionId.value = await window.api.session.begin()
    scanning.value = true
    // The earlier capture cannot be rebuilt from here on; free its disk.
    if (replaced) void window.api.session.discard(replaced)
  }

  /** Put a finished result away, so the workflow returns to scanning. The
   * staged frames stay, so the same capture can be reconstructed again. */
  function clearResult(): void {
    result.value = null
    meshData.value = null
    meshFormat.value = 'stl'
    savedPath.value = null
    reconstructError.value = null
  }

  /** Stop scanning and close the session. Staged frames are kept for reconstruct. */
  async function endScan(): Promise<void> {
    scanning.value = false
    const id = sessionId.value
    if (id) await window.api.session.end(id)
  }

  /** Encode-and-stage a keyframe to the active session, updating the count. */
  async function stageFrame(pngBytes: Uint8Array): Promise<void> {
    const id = sessionId.value
    if (!id) return
    frameCount.value = await window.api.session.stageFrame({ sessionId: id, data: pngBytes })
  }

  /** Stage one image of the empty scene for a turn-the-object scan. */
  async function stageBackground(pngBytes: Uint8Array): Promise<void> {
    const id = sessionId.value
    if (!id) return
    backgroundCount.value = await window.api.session.stageFrame({
      sessionId: id,
      data: pngBytes,
      kind: 'background',
    })
  }

  /** Stage one Ciclop laser step: the stripes found at one turntable angle. */
  async function stageLaserStep(json: Uint8Array): Promise<void> {
    const id = sessionId.value
    if (!id) return
    laserStepCount.value = await window.api.session.stageFrame({
      sessionId: id,
      data: json,
      kind: 'laser',
    })
  }

  /** Stage the camera's intrinsics (a Ciclop knows them; a webcam does not). */
  async function stageIntrinsics(json: Uint8Array): Promise<void> {
    const id = sessionId.value
    if (!id) return
    await window.api.session.stageFrame({ sessionId: id, data: json, kind: 'intrinsics' })
  }

  /** Stage a turntable scan's angle record, replacing the last one. */
  async function stageTurntable(json: Uint8Array): Promise<void> {
    const id = sessionId.value
    if (!id) return
    await window.api.session.stageFrame({ sessionId: id, data: json, kind: 'turntable' })
  }

  /** True when something was captured to reconstruct: frames, or laser steps. */
  const hasCapture = computed(() => frameCount.value > 0 || laserStepCount.value > 0)

  /** A capture or a result the user has not saved: quitting would lose it. */
  const hasUnsavedWork = computed(
    () => (scanning.value || hasCapture.value || result.value !== null) && savedPath.value === null,
  )

  /** Run a reconstruction on the sidecar with the active preset's settings.
   * The context only shapes the advice when it fails. */
  async function runReconstruction(context: ErrorContext = {}): Promise<void> {
    await reconstructWith(
      {
        backend: effectiveBackend.value,
        quality: quality.value,
        color: color.value,
        // Only Depth Anything 3 has selectable checkpoint sizes.
        checkpoint: usesCheckpoint.value ? effectiveCheckpoint.value : undefined,
        device: device.value,
        output: effectiveOutput.value,
        sessionId: sessionId.value ?? undefined,
        motion: sessionMotion.value,
        depthModel: depthModel.value,
        ciclop:
          effectiveBackend.value === CICLOP_LASER_BACKEND
            ? { ...useCiclopStore().scanOptions }
            : undefined,
      },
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
    await reconstructWith({
      backend: SYNTHETIC_BACKEND,
      quality: quality.value,
      color: false,
      device: device.value,
      output: 'mesh',
    })
  }

  async function reconstructWith(
    request: ReconstructRequest,
    context: ErrorContext = {},
  ): Promise<void> {
    // Every run starts its bar from empty: an import that just finished left
    // its own 100% behind, and so does the previous run.
    useEngineStore().resetProgress()
    reconstructing.value = true
    reconstructError.value = null
    result.value = null
    meshData.value = null
    savedPath.value = null
    try {
      const res = await window.api.sidecar.reconstruct(request)
      result.value = res
      // Prefer the previewPath the backend nominates (GLB for color, else STL).
      const previewSource = res.previewPath ?? res.meshPath
      meshFormat.value = formatFromPath(previewSource)
      try {
        meshData.value = await window.api.readArtifact({ path: previewSource })
      } catch {
        // The result and its counts still stand and Save still works; the
        // viewer just cannot show this artifact. MeshViewer handles the null.
        meshData.value = null
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      // A user cancel is not a failure: clear the busy state without a red error.
      reconstructError.value = isCancelError(message)
        ? null
        : humanReconstructError(message, context)
    } finally {
      reconstructing.value = false
    }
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

    importing.value = true
    reconstructError.value = null
    let staged: { sessionId: string; frameCount: number }
    try {
      const budget = maxFrames ?? (targetFrames.value > 0 ? targetFrames.value : 40)
      staged = await window.api.sidecar.prepareMedia({ token: chosen.token, maxFrames: budget })
    } catch (cause) {
      // The earlier capture is untouched, so it can still be rebuilt.
      const message = cause instanceof Error ? cause.message : String(cause)
      reconstructError.value = isCancelError(message) ? null : humanReconstructError(message)
      return false
    } finally {
      importing.value = false
    }

    // Only a successful import replaces the earlier capture and result.
    frameCount.value = staged.frameCount
    laserStepCount.value = 0
    backgroundCount.value = 0
    emptySceneSkipped.value = false
    objectPlaced.value = false
    sessionMotion.value = 'camera'
    result.value = null
    meshData.value = null
    meshFormat.value = 'stl'
    savedPath.value = null
    const replaced = sessionId.value
    sessionId.value = staged.sessionId
    if (replaced) void window.api.session.discard(replaced)

    await runReconstruction()
    return true
  }

  /** Stop the running reconstruction or import, leaving a live scan alone. */
  async function cancelReconstruction(): Promise<void> {
    await window.api.sidecar.cancel(['reconstruct', 'import'])
  }

  /** Save one artifact (a file or, for COLMAP, a folder) to a user-chosen path,
   * remembering it for the Reveal action. Surfaces a failure rather than letting
   * it become an unhandled rejection. */
  async function saveArtifact(sourcePath: string, defaultName: string): Promise<string | null> {
    try {
      const path = await window.api.exportArtifact({ sourcePath, defaultName })
      if (path) savedPath.value = path
      return path
    } catch {
      reconstructError.value = 'Could not save that file. Try a different location.'
      return null
    }
  }

  /** Show a saved file in the OS file browser. */
  async function reveal(path: string): Promise<void> {
    await window.api.reveal(path)
  }

  return {
    presetId,
    motion,
    motionLock,
    backendLock,
    setBackendLock,
    depthModel,
    setMotionLock,
    setDepthModel,
    sessionMotion,
    effectiveMotion,
    usesMotion,
    needsEmptyScene,
    needsPlacement,
    backgroundCount,
    skipEmptyScene,
    confirmPlacement,
    setMotion,
    stageBackground,
    stageLaserStep,
    stageIntrinsics,
    stageTurntable,
    hasUnsavedWork,
    backendOverride,
    qualityOverride,
    colorOverride,
    checkpointOverride,
    recommendedBackend,
    device,
    output,
    effectiveCheckpoint,
    usesCheckpoint,
    supportsRichOutput,
    effectiveOutput,
    canGaussian,
    hasOverrides,
    frameCount,
    laserStepCount,
    hasCapture,
    scanning,
    sessionId,
    reconstructing,
    importing,
    result,
    reconstructError,
    meshData,
    meshFormat,
    savedPath,
    activePreset,
    captureStrategy,
    quality,
    color,
    targetFrames,
    defaultBackend,
    effectiveBackend,
    usesCamera,
    selectPreset,
    runSyntheticTest,
    setBackendOverride,
    setQualityOverride,
    setColorOverride,
    setCheckpointOverride,
    setRecommendedBackend,
    setDevice,
    setOutput,
    resetOverrides,
    beginScan,
    clearResult,
    endScan,
    stageFrame,
    runReconstruction,
    importMedia,
    cancelReconstruction,
    saveArtifact,
    reveal,
  }
})
