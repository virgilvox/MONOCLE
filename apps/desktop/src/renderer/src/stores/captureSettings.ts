import type { ScanPreset } from '@monoclejs/fusion'
import type { Rotation } from '../lib/frameRotation'
import type {
  CaptureMotion,
  DepthModel,
  PhotogrammetryOptions,
  ReconstructDevice,
  ReconstructOutput,
  SplatSource,
} from '@monoclejs/protocol'
import { computed, ref, type Ref } from 'vue'
import { coerceOutput, coerceSplat, DA3_BACKEND } from '../lib/outputs'
import { DEFAULT_PRESET, SCAN_PRESETS, type Quality } from '../lib/presets'
import { mayRunDa3, resolveScanBackend } from '../lib/scanEngine'

/**
 * The scan settings slice of the capture store: the chosen preset, the
 * Advanced overrides layered on it, the standalone device and output picks,
 * and what moves during the scan, plus everything derived from them. Not a
 * store itself; useCaptureStore composes it.
 *
 * `scanning` is the capture session's flag. The preset, motion and lock setters
 * do nothing while it is true, so a running capture's settings cannot change.
 */
export function useScanSettings(scanning: Readonly<Ref<boolean>>) {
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
  /** Whether a depth camera's poses may be estimated from the depth, live by
   * hand or for a recording without poses (docs/FUSION-PLAN.md, section 2).
   * On by default since 1.3.1: without it a hand-held depth scan cannot run,
   * and the marker mat that would replace it is not built. */
  const markerless = ref(true)
  /** How a webcam's image is turned upright (a Ciclop keeps its own mounting). */
  const cameraRotation = ref<Rotation>(0)
  /** What a hand-held depth scan holds: it sizes the volume. */
  const handheldPreset = ref<ScanPreset>('object')
  /** Tighten Depth Anything 3's own camera positions with COLMAP and run it
   * again at them. On by default; a moving camera only. */
  const refinePoses = ref(true)
  /** How a Gaussian splat is made. */
  const splat = ref<SplatSource>('auto')
  /** The Photogrammetry method's engine, detail and depth. */
  const photogrammetry = ref<Required<PhotogrammetryOptions>>({
    engine: 'auto',
    detail: 'medium',
    depth: 'auto',
  })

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
  /** True when the scan may run Depth Anything 3, which has sizes. */
  const usesCheckpoint = computed(() =>
    mayRunDa3(effectiveBackend.value, depthModel.value, effectiveMotion.value),
  )
  /** True when the backend can emit the rich outputs (point cloud, splat, COLMAP). */
  const supportsRichOutput = computed(() => effectiveBackend.value === DA3_BACKEND)
  /** The output actually sent: coerced to mesh when the backend or checkpoint
   * cannot produce the chosen rich product, so a stale gaussian pick never
   * reaches the sidecar. */
  const effectiveOutput = computed(() => coerceOutput(effectiveBackend.value, output.value))
  /** The splat source sent: learned only with the Giant checkpoint. */
  const effectiveSplat = computed(() => coerceSplat(splat.value, effectiveCheckpoint.value))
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

  function setMarkerless(next: boolean): void {
    markerless.value = next
  }

  function setHandheldPreset(next: ScanPreset): void {
    handheldPreset.value = next
  }

  function setRefinePoses(next: boolean): void {
    refinePoses.value = next
  }

  function setSplat(next: SplatSource): void {
    splat.value = next
  }

  function setPhotogrammetry(next: PhotogrammetryOptions): void {
    photogrammetry.value = { ...photogrammetry.value, ...next }
  }

  function setBackendOverride(id: string | null): void {
    backendOverride.value = id
  }

  function setQualityOverride(next: Quality | null): void {
    qualityOverride.value = next
  }

  function setColorOverride(next: boolean | null): void {
    colorOverride.value = next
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

  return {
    presetId,
    backendOverride,
    qualityOverride,
    colorOverride,
    checkpointOverride,
    recommendedBackend,
    device,
    output,
    motion,
    motionLock,
    backendLock,
    depthModel,
    markerless,
    cameraRotation,
    handheldPreset,
    refinePoses,
    splat,
    photogrammetry,
    activePreset,
    captureStrategy,
    quality,
    color,
    targetFrames,
    usesMotion,
    effectiveMotion,
    defaultBackend,
    effectiveBackend,
    effectiveCheckpoint,
    usesCheckpoint,
    supportsRichOutput,
    effectiveOutput,
    effectiveSplat,
    hasOverrides,
    usesCamera,
    selectPreset,
    setMotion,
    setMotionLock,
    setBackendLock,
    setDepthModel,
    setMarkerless,
    setHandheldPreset,
    setRefinePoses,
    setSplat,
    setPhotogrammetry,
    setBackendOverride,
    setQualityOverride,
    setColorOverride,
    setCheckpointOverride,
    setRecommendedBackend,
    setDevice,
    setOutput,
    resetOverrides,
  }
}
