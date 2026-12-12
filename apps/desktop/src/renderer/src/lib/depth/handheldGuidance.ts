/**
 * The words a hand-held depth scan shows: what each volume preset is for,
 * how tracking is going, and what would help. Pure, so the wording is
 * tested apart from the panel.
 */

import type { ScanPreset } from '@monoclejs/fusion'
import type { HandheldAdvice, HandheldStatus } from '../../workers/fusion/protocol'

export interface PresetChoice {
  value: ScanPreset
  label: string
  /** How large and how fine, and how to hold the camera. */
  detail: string
}

export const HANDHELD_PRESETS: readonly PresetChoice[] = [
  {
    value: 'object',
    label: 'Object',
    detail:
      'Up to about 75 cm across, in 3 mm steps. Hold the depth camera 0.6 to 1 m away and walk ' +
      'around the object.',
  },
  {
    value: 'person',
    label: 'Person',
    detail:
      'Up to 2 m, in 8 mm steps. Stand about 1 m away and circle the person, who keeps still.',
  },
  {
    value: 'room',
    label: 'Room',
    detail:
      'Up to about 5 m across, in 2 cm steps. Sweep the walls slowly, keeping some furniture or ' +
      'corners in view.',
  },
]

export type Tone = 'ok' | 'warn' | 'error'

/** One line on how the scan is going. */
export function trackingLine(status: HandheldStatus | null): { text: string; tone: Tone } {
  if (!status) return { text: 'Not scanning.', tone: 'ok' }
  switch (status.state) {
    case 'starting':
      return { text: 'Starting. Hold the depth camera still.', tone: 'ok' }
    case 'tracking':
      return { text: `Tracking. ${frames(status.fused)} fused.`, tone: 'ok' }
    case 'settling':
      return { text: 'Found again. Hold steady for a moment.', tone: 'warn' }
    case 'lost':
      return { text: 'Tracking lost.', tone: 'error' }
    case 'stopped':
      return status.error
        ? { text: `${status.error} ${frames(status.fused)} fused.`, tone: 'warn' }
        : { text: `Stopped. ${frames(status.fused)} fused.`, tone: 'ok' }
    case 'failed':
      return { text: `Tracking stopped: ${status.error ?? 'unknown error'}`, tone: 'error' }
  }
}

/** What would help right now, or null when nothing would. */
export function adviceText(advice: HandheldAdvice, preset: ScanPreset): string | null {
  switch (advice) {
    case 'none':
      return null
    case 'lost':
      return 'Point the depth camera back at something already scanned and hold it still.'
    case 'fast':
      return 'Moving too fast for tracking to follow. Slow down.'
    case 'range':
      return preset === 'object'
        ? 'The object is out of view or out of range. Keep it in the middle of the view, 0.6 to 1 m away.'
        : 'Little of the view is in range. Keep what you are scanning in view, at least 0.6 m away.'
    case 'flat':
      return preset === 'room'
        ? 'Too little shape in view to follow the camera. Include a corner or some furniture.'
        : 'Too little shape in view to follow the camera. Bring more of the subject into view.'
  }
}

function frames(count: number): string {
  return count === 1 ? '1 frame' : `${count.toLocaleString()} frames`
}

/** While the scan is fused again from its recording. */
export function refiningLine(progress: { done: number; total: number } | null): string {
  if (!progress || progress.total === 0) return 'Reading the recorded frames.'
  return `Rebuilding the surface in detail: ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} frames.`
}

/** What a finished scan's surface came from, for the panel after it. */
export function outcomeLine(
  outcome: { voxel: number | null; frames: number; note: string | null } | null,
): string | null {
  if (!outcome) return null
  if (outcome.voxel !== null) {
    const mm = outcome.voxel * 1000
    return `Rebuilt at ${mm < 10 ? mm.toFixed(1) : Math.round(mm)} mm detail from ${outcome.frames.toLocaleString()} frames.`
  }
  return outcome.note
}
