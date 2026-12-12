/**
 * Plain words for a result the sidecar flagged (ScanWarning in
 * @monoclejs/protocol): what went wrong and what to do next time.
 */

import type { ScanWarning } from '@monoclejs/protocol'

const WARNINGS: Record<ScanWarning, { title: string; advice: string }> = {
  sparse: {
    title: 'This scan came out mostly empty.',
    advice:
      'Very little surface fused, which usually means the frames did not agree: dim light, motion blur, or a subject that moved. Light the object well, move slowly, and keep it still. To scan a person, have someone else carry the camera.',
  },
  uncalibrated: {
    title: "This laser scan used a stock Ciclop's measurements.",
    advice:
      'The scanner has not been calibrated, so the shape and size are approximate. Calibrate it once from the Ciclop panel (with the printed pattern, or on the empty platform) and scan again.',
  },
  'tracking-gaps': {
    title: 'Markerless tracking lost the camera on part of this scan.',
    advice:
      'Those frames were placed by guesswork, so parts of the surface may be offset or doubled. Move the camera more slowly, keep more of the scene in view, and avoid plain walls and dark areas.',
  },
  'unclosed-loop': {
    title: 'Markerless tracking found nothing to check its drift against.',
    advice:
      'No part of the scan matched an earlier part, so small errors added up unchecked. If the camera went all the way round, look for doubled surfaces; finishing a scan where it started lets the tracker close the loop.',
  },
  'missing-poses': {
    title: 'Some frames of this recording had no camera position.',
    advice:
      'The recording app saved no position for them, so they were left out. The rest of the scan used the positions it saved.',
  },
}

export function warningText(warning: ScanWarning): { title: string; advice: string } {
  return WARNINGS[warning]
}
