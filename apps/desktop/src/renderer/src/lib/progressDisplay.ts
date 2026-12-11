/**
 * What the reconstruction progress row shows. The sidecar reports one overall
 * ratio per job (monocle_sidecar/progress.py), but a run is only finished when
 * its result arrives: the last note of a stage can read 1.0 while files are
 * still being written, so a running job never shows 100%.
 */

const STAGE_LABELS: Record<string, string> = {
  import: 'Reading media',
  load: 'Loading frames',
  infer: 'Depth model',
  pose: 'Placing cameras',
  fuse: 'Fusing',
  backproject: 'Building surface',
  mesh: 'Cleaning mesh',
  write: 'Saving files',
  calibrate: 'Calibrating',
}

/** Whole percent for the bar, at most 99 until the run has returned. */
export function displayPercent(ratio: number | null | undefined, running: boolean): number {
  const value = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio as number)) : 0
  const percent = Math.floor(value * 100)
  return running ? Math.min(99, percent) : percent
}

/** A readable name for a sidecar stage; unknown stages pass through. */
export function stageLabel(stage: string | null | undefined): string {
  if (!stage) return 'Working'
  return STAGE_LABELS[stage] ?? stage
}
