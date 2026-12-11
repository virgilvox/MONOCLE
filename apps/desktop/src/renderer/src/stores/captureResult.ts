import type { ReconstructResult } from '@monoclejs/protocol'
import { ref } from 'vue'
import { reconstructFailure, type ErrorContext } from '../lib/errors'
import { formatFromPath, type MeshFormat } from '../lib/meshFormat'
import { useEngineStore } from './engine'
import type { ReconstructRequest } from '../../../shared/ipc'

/**
 * The result slice of the capture store: the reconstruct and import jobs' busy
 * state, the result with its artifact bytes loaded for the 3D preview, the
 * error to show, and saving the artifact. Not a store itself; useCaptureStore
 * composes it.
 */
export function useCaptureResult() {
  const reconstructing = ref(false)
  const importing = ref(false)
  const result = ref<ReconstructResult | null>(null)
  const reconstructError = ref<string | null>(null)
  const meshData = ref<Uint8Array | null>(null)
  const meshFormat = ref<MeshFormat>('stl')
  const savedPath = ref<string | null>(null)

  /** Drop the result and its preview, leaving any error on show. */
  function dropResult(): void {
    result.value = null
    meshData.value = null
    meshFormat.value = 'stl'
    savedPath.value = null
  }

  /** Put a finished result away, so the workflow returns to scanning. The
   * staged frames stay, so the same capture can be reconstructed again. */
  function clearResult(): void {
    dropResult()
    reconstructError.value = null
  }

  /** Run one reconstruction on the sidecar and load its preview. The context
   * only shapes the advice when it fails. */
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
      // A user cancel is not a failure: clear the busy state without a red error.
      reconstructError.value = reconstructFailure(cause, context)
    } finally {
      reconstructing.value = false
    }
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
    reconstructing,
    importing,
    result,
    reconstructError,
    meshData,
    meshFormat,
    savedPath,
    dropResult,
    clearResult,
    reconstructWith,
    cancelReconstruction,
    saveArtifact,
    reveal,
  }
}
