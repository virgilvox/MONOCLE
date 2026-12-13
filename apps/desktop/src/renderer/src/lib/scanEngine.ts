/**
 * Resolve which reconstruction engine a scan preset will actually run, and name
 * it for the UI. The object-scan card promises "the best method is chosen for
 * your machine"; this module makes that choice visible. It is pure (no store,
 * no DOM) so the capture store and the preset cards share one resolution and
 * the tests can pin it down.
 */

import type { CaptureMotion, DepthModel } from '@monoclejs/protocol'
import { DA3_BACKEND } from './outputs'

/** The only backend that can scan an object turning in front of a still camera
 * (its sidecar engine masks the object against the empty scene, or with ISNet). */
export const TURNED_OBJECT_BACKEND = 'depth-anything-v2-walk'

/**
 * Backends whose method is an adaptive multi-view reconstruction, for which the
 * machine's recommendation may stand in. A preset pinned to a different backend
 * for a reason (the single-frame snapshot, the synthetic diagnostic) keeps its
 * own backend, so the recommendation never silently runs the wrong model.
 */
export const ADAPTIVE_BACKENDS = new Set<string>(['depth-anything-3', 'depth-anything-v2-walk'])

/**
 * The backend a preset would run right now. An explicit Advanced pin wins;
 * otherwise a turned object needs the walk-around backend, the machine's
 * recommendation stands in for an adaptive preset backend, and a
 * purpose-pinned backend keeps itself. This is the capture
 * store's effectiveBackend rule, extracted so the preset cards can apply the
 * exact same resolution per card.
 */
export function resolveScanBackend(
  presetBackend: string,
  backendOverride: string | null,
  recommendedBackend: string | null,
  motion: CaptureMotion = 'camera',
): string {
  if (backendOverride) return backendOverride
  if (!ADAPTIVE_BACKENDS.has(presetBackend)) return presetBackend
  if (motion === 'object') return TURNED_OBJECT_BACKEND
  if (recommendedBackend) return recommendedBackend
  return presetBackend
}

/**
 * Whether a scan may run Depth Anything 3, and so takes its size: the
 * whole-scene DA3 method always, and the Object scan when the camera moves and
 * its depth model is not pinned to V2 (the sidecar's final_engine_kind).
 */
export function mayRunDa3(backend: string, depthModel: DepthModel, motion: CaptureMotion): boolean {
  if (backend === DA3_BACKEND) return true
  return backend === TURNED_OBJECT_BACKEND && motion === 'camera' && depthModel !== 'da2'
}

/** Plain engine names for the "Runs:" line on the preset cards. */
const ENGINE_LABELS: Record<string, string> = {
  'depth-anything-3': 'Depth Anything 3 (whole scene)',
  'depth-anything-v2-walk': 'Object scan',
  'depth-anything-v2-small': 'Depth Anything V2 (single frame)',
  synthetic: 'Synthetic test mesh',
}

/** Human name for a backend id. Falls back to the id for an unknown backend, so
 * a new engine still shows something honest rather than nothing. */
export function engineLabel(backend: string): string {
  return ENGINE_LABELS[backend] ?? backend
}

/**
 * What the object scan runs on this machine. The sidecar picks Depth
 * Anything 3 for a moving camera when torch has a GPU and the model is
 * installed (pipelines/scan_engine.py), and the object engine on Depth
 * Anything V2 otherwise, including for every turned object.
 */
export function objectScanDetail(gpu: boolean, da3Installed: boolean): string {
  return gpu && da3Installed
    ? 'Depth Anything 3 on your GPU when the camera moves; Depth Anything V2 when the object turns'
    : 'Depth Anything V2'
}

/**
 * Which Advanced settings a backend reads. Every backend decimates to the
 * quality tier's triangle cap (the Object scan too: its 2 mm Depth Anything 3
 * fusion and the depth camera's 1 mm rebuild both pass the Balanced cap), so
 * Quality always shows; a pick the user cannot see would still apply. Only
 * standalone Depth Anything 3 picks a compute device.
 */
export function backendSettings(backend: string): { quality: boolean; device: boolean } {
  return {
    quality: true,
    device: backend === 'depth-anything-3',
  }
}
