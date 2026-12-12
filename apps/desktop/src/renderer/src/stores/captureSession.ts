import type { CaptureMotion } from '@monoclejs/protocol'
import { computed, ref } from 'vue'

/**
 * The capture session slice of the capture store: the main-process session the
 * frames stage into, what has been staged so far, and the empty-scene steps of
 * a turn-the-object scan. Not a store itself; useCaptureStore composes it.
 */
export function useCaptureSession() {
  // What moved while the current session's frames were taken. Fixed when the
  // session starts, so changing the choice afterwards cannot send frames to the
  // wrong engine; imported media has no empty scene, so it is always 'camera'.
  const sessionMotion = ref<CaptureMotion>('camera')
  const frameCount = ref(0)
  // Turntable steps of a Ciclop laser scan staged so far (stripes, not frames).
  const laserStepCount = ref(0)
  // Empty-scene images staged for a turn-the-object scan.
  const backgroundCount = ref(0)
  // A surface fused in the app (the depth camera on the turntable) is staged.
  const fusedMeshStaged = ref(false)
  // The user skipped the empty scene (the object was already in place). The
  // sidecar then masks the object with a model instead of the difference.
  const emptySceneSkipped = ref(false)
  // The user has put the object back after the empty scene and said so.
  // Frames are kept only from then on, so placing the object is never scanned.
  const objectPlaced = ref(false)
  const scanning = ref(false)
  const sessionId = ref<string | null>(null)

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

  /** True when something was captured to reconstruct: frames, laser steps,
   * or a surface fused in the app. */
  const hasCapture = computed(
    () => frameCount.value > 0 || laserStepCount.value > 0 || fusedMeshStaged.value,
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

  /** Start the counts and empty-scene steps over for a capture of `frames`
   * frames taken with `motion`. */
  function resetCapture(motion: CaptureMotion, frames = 0): void {
    frameCount.value = frames
    laserStepCount.value = 0
    backgroundCount.value = 0
    fusedMeshStaged.value = false
    emptySceneSkipped.value = false
    objectPlaced.value = false
    sessionMotion.value = motion
  }

  /** Open a new session in the main process and start scanning. The session it
   * replaces cannot be rebuilt from here on, so its disk is freed. */
  async function openSession(): Promise<void> {
    const replaced = sessionId.value
    sessionId.value = await window.api.session.begin()
    scanning.value = true
    if (replaced) void window.api.session.discard(replaced)
  }

  /** Make an already staged session (an import) the current one, freeing the
   * session it replaces. */
  function adoptSession(id: string): void {
    const replaced = sessionId.value
    sessionId.value = id
    if (replaced) void window.api.session.discard(replaced)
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

  /** Stage the surface the fusion worker built, as binary PLY in metres. */
  async function stageFusedMesh(ply: Uint8Array): Promise<void> {
    const id = sessionId.value
    if (!id) return
    await window.api.session.stageFrame({ sessionId: id, data: ply, kind: 'fused-mesh' })
    fusedMeshStaged.value = true
  }

  /** Stage a hand-held depth scan's record: its volume and every frame's pose. */
  async function stageDepthHandheld(json: Uint8Array): Promise<void> {
    const id = sessionId.value
    if (!id) return
    await window.api.session.stageFrame({ sessionId: id, data: json, kind: 'depth-handheld' })
  }

  /** Stage a depth turntable scan's record: its axis, volume and stops. */
  async function stageDepthTurntable(json: Uint8Array): Promise<void> {
    const id = sessionId.value
    if (!id) return
    await window.api.session.stageFrame({ sessionId: id, data: json, kind: 'depth-turntable' })
  }

  return {
    sessionMotion,
    frameCount,
    laserStepCount,
    fusedMeshStaged,
    backgroundCount,
    scanning,
    sessionId,
    needsEmptyScene,
    needsPlacement,
    hasCapture,
    skipEmptyScene,
    confirmPlacement,
    resetCapture,
    openSession,
    adoptSession,
    endScan,
    stageFrame,
    stageBackground,
    stageLaserStep,
    stageIntrinsics,
    stageTurntable,
    stageFusedMesh,
    stageDepthTurntable,
    stageDepthHandheld,
  }
}
