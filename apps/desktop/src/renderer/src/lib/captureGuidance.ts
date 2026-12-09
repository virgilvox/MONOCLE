/**
 * What the capture HUD tells the user, from the keyframe gate's verdict and how
 * the scan is being captured. Pure, so the wording for each motion is pinned
 * by tests rather than buried in the component.
 */

import type { CaptureMotion } from '@monoclejs/protocol'
import type { GateReason } from '../composables/useKeyframeGate'
import type { CaptureStrategy } from './presets'

export type GuidanceTone = 'good' | 'warn' | 'wait'

export interface Guidance {
  text: string
  tone: GuidanceTone
}

/** The badge for the empty-scene step of a turn-the-object scan. */
export const EMPTY_SCENE_GUIDANCE: Guidance = {
  text: 'Take the object away, then capture the empty scene',
  tone: 'wait',
}

/** Between the empty scene and the first kept frame. */
export const PLACEMENT_GUIDANCE: Guidance = {
  text: 'Put the object back, then press start',
  tone: 'wait',
}

/** The badge line for the gate's latest verdict. */
export function gateGuidance(reason: GateReason, motion: CaptureMotion): Guidance {
  const turning = motion === 'object'
  switch (reason) {
    case 'accepted':
    case 'first':
      return { text: 'Good frame captured', tone: 'good' }
    case 'too-blurry':
      return {
        text: turning ? 'Too blurry, turn more gently' : 'Too blurry, hold the camera still',
        tone: 'warn',
      }
    case 'hold-steady':
      return {
        text: turning ? 'Turning too fast, slow down' : 'Moving too fast, slow down',
        tone: 'warn',
      }
    case 'move-more':
      return {
        text: turning ? 'Turn the object a little more' : 'Move to a new angle',
        tone: 'wait',
      }
    case 'no-object':
      return { text: 'Put the object back where it was', tone: 'wait' }
    default:
      return { text: 'Looking for a sharp frame', tone: 'wait' }
  }
}

/** The line under the coverage bar. */
export function coverageHint(
  strategy: CaptureStrategy,
  motion: CaptureMotion,
  staged: number,
  target: number,
): string {
  if (strategy === 'single') return 'Capturing one sharp frame'
  if (target > 0 && staged >= target) return 'Plenty of coverage, you can stop'
  if (motion === 'object') {
    if (staged === 0) return 'Turn the object slowly, keep the camera and your hands out of view'
    return 'Keep turning for a full circle'
  }
  if (staged === 0) return 'Move the camera around the object, keep the object still'
  return 'Keep circling for full coverage'
}
