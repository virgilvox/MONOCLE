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
}

export function warningText(warning: ScanWarning): { title: string; advice: string } {
  return WARNINGS[warning]
}
