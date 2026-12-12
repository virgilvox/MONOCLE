/**
 * Experimental live reconstruction: a mesh that forms in the 3D preview as the
 * scan runs. Only applies to multi-view (walk-around) captures. Owns the live
 * session state and derives what the 3D viewer should show: the live-forming
 * mesh during a live scan, otherwise the finished reconstruction.
 */

import { computed, ref } from 'vue'
import { humanReconstructError, isCancelError } from '../lib/errors'
import { useCaptureStore } from '../stores/capture'

export function useLiveReconstruction() {
  const capture = useCaptureStore()

  const liveEnabled = ref(false)
  const liveActive = ref(false)
  /** Why the live preview stopped during the scan. The scan itself goes on, so
   * this is a notice on the Scan step, not a failed reconstruction. */
  const liveError = ref<string | null>(null)
  const liveMeshData = ref<Uint8Array | null>(null)
  const liveFrameCount = ref(0)
  let unsubMesh: (() => void) | null = null
  // Monotonic token identifying the current live session. The sidecar only
  // observes a cancel between fusion steps, so a session's promise can settle
  // long after Stop; the token lets late callbacks tell whether the state they
  // would touch still belongs to them.
  let liveSession = 0
  // Highest frameCount whose mesh has been shown in this session. Reads are
  // async and can resolve out of order; a read lands only if it is newer than
  // what is on screen. Requiring it to be the newest *requested* instead would
  // starve the preview whenever notes arrive faster than one read takes.
  let newestShown = 0
  const canLive = computed(() => capture.usesCamera && capture.captureStrategy === 'multi-view')

  const previewData = computed(() => (liveActive.value ? liveMeshData.value : capture.meshData))
  const previewFormat = computed(() => (liveActive.value ? 'ply' : capture.meshFormat))
  const previewHasResult = computed(() =>
    liveActive.value ? liveMeshData.value !== null : capture.result !== null,
  )
  // A live scan always forms a mesh; a finished run carries its own output kind so
  // the viewer can be honest about a Gaussian splat or COLMAP model it cannot show.
  const previewOutput = computed(() =>
    liveActive.value ? 'mesh' : (capture.result?.output ?? 'mesh'),
  )

  function startLive(): void {
    const sessionId = capture.sessionId
    if (!sessionId) return
    const session = ++liveSession
    liveActive.value = true
    liveError.value = null
    liveMeshData.value = null
    liveFrameCount.value = 0
    newestShown = 0
    // The camera stays on screen: the user is mid walk-around and needs to see
    // what they are framing. The 3D Preview tab unlocks (liveActive enables it)
    // so they can switch over and watch the mesh form whenever they choose.
    unsubMesh = window.api.sidecar.onMeshUpdate(
      (note) => void onMeshUpdate(session, note.meshPath, note.frameCount),
    )
    // Fire-and-forget: it resolves when the scan cancels it. A rejection (the
    // sidecar dying, a bad session) must not leave the Live badge stuck, so drop
    // the live state and surface the error where reconstruction errors show.
    // Only if this call is still the current session, though: a late rejection
    // from a stopped session must not tear down a newer one's listener or badge.
    window.api.sidecar
      .liveReconstruct({
        sessionId,
        color: capture.color,
        motion: capture.sessionMotion,
        markerless: capture.markerless,
      })
      .catch((cause) => {
        if (session !== liveSession) return
        const message = cause instanceof Error ? cause.message : String(cause)
        if (unsubMesh) {
          unsubMesh()
          unsubMesh = null
        }
        liveActive.value = false
        if (!isCancelError(message)) liveError.value = humanReconstructError(message)
      })
  }

  async function onMeshUpdate(
    session: number,
    meshPath: string,
    frameCount: number,
  ): Promise<void> {
    // A note from a stopped session, or no newer than the mesh on screen, would
    // put a stale mesh up.
    if (session !== liveSession || frameCount <= newestShown) return
    try {
      const data = await window.api.readArtifact({ path: meshPath })
      if (session !== liveSession || frameCount <= newestShown) return
      newestShown = frameCount
      liveMeshData.value = data
      liveFrameCount.value = frameCount
    } catch {
      // A versioned mesh file may already be gone; the next update will land.
    }
  }

  function stopLive(): void {
    // Invalidate the session so in-flight mesh reads and late notes are dropped.
    liveSession += 1
    if (unsubMesh) {
      unsubMesh()
      unsubMesh = null
    }
    if (liveActive.value) {
      void window.api.sidecar.cancel(['live'])
      liveActive.value = false
    }
  }

  return {
    liveEnabled,
    liveActive,
    liveError,
    liveMeshData,
    liveFrameCount,
    canLive,
    previewData,
    previewFormat,
    previewHasResult,
    previewOutput,
    startLive,
    stopLive,
  }
}
