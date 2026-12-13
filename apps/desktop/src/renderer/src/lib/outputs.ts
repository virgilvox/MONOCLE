/**
 * Output products and the Depth Anything 3 checkpoint vocabulary. The rich
 * outputs (point cloud, splat, COLMAP) are native to DA3, so the tables and the
 * coercion rule that gate them live together here, pure and unit-testable.
 */

import type { ReconstructOutput, SplatSource } from '@monoclejs/protocol'

/** The backend id whose model has selectable checkpoint sizes. */
export const DA3_BACKEND = 'depth-anything-3'

/** Depth Anything 3 checkpoint sizes. BASE is Apache-2.0; the others are
 * heavier and CC-BY-NC (non-commercial), so they are opt-in. */
export const DA3_SIZES: { id: string; label: string; note?: string }[] = [
  { id: 'base', label: 'Base', note: 'Apache-2.0' },
  { id: 'large', label: 'Large', note: 'non-commercial, slower' },
  { id: 'giant', label: 'Giant', note: 'non-commercial, slowest' },
]

/** The DA3 checkpoint with a learned Gaussian-splat head. Every other size
 * makes a quick splat from its depth instead. */
export const GAUSSIAN_CHECKPOINT = 'giant'

/**
 * Output products a reconstruction can yield. `mesh` runs on any backend; the
 * richer products are native to Depth Anything 3, so they are gated behind it.
 */
export const OUTPUT_KINDS: {
  id: ReconstructOutput
  label: string
  note: string
  richOnly?: boolean
}[] = [
  {
    id: 'mesh',
    label: 'Mesh',
    note: 'A surface for viewing and printing. Works with any model. Close holes in your slicer if it reports any.',
  },
  {
    id: 'pointCloud',
    label: 'Point cloud',
    note: 'Colored points. Needs Depth Anything 3.',
    richOnly: true,
  },
  {
    id: 'gaussian',
    label: 'Gaussian splat',
    note: 'A splat file for splat viewers (SuperSplat, Spark, Polycam). Any model size; Giant adds a learned splat.',
    richOnly: true,
  },
  {
    id: 'colmap',
    label: 'COLMAP model',
    note: 'Sparse model for other tools. Needs Depth Anything 3.',
    richOnly: true,
  },
]

/** How a splat is made (ReconstructParams.splat). */
export const SPLAT_SOURCES: { id: SplatSource; label: string; note: string }[] = [
  {
    id: 'auto',
    label: 'Automatic',
    note: 'Learned with the Giant model size, quick from depth with any other.',
  },
  {
    id: 'quick',
    label: 'Quick, from depth',
    note: 'One soft dot per depth pixel, in the photo colour. Any model size, no extra time.',
  },
  {
    id: 'learned',
    label: 'Learned (Giant)',
    note: "Depth Anything 3 Giant's own splat. Giant is a 5.4 GB non-commercial download and needs a graphics card with about 12 GB to spare: a 16 GB Mac runs out of memory even on two views.",
  },
]

/** The splat source actually sent: a learned splat needs Giant, so without it
 * the choice falls back to automatic (which then makes a quick one). */
export function coerceSplat(choice: SplatSource, checkpoint: string): SplatSource {
  return choice === 'learned' && checkpoint !== GAUSSIAN_CHECKPOINT ? 'auto' : choice
}

/**
 * Coerce an output kind to what the selected backend can actually produce. Only
 * Depth Anything 3 emits the rich products (point cloud, splat, COLMAP), so a
 * stale pick never reaches (and is rejected by) another backend. Pure so the
 * store and its tests share it.
 */
export function coerceOutput(backend: string, output: ReconstructOutput): ReconstructOutput {
  return backend === DA3_BACKEND ? output : 'mesh'
}
