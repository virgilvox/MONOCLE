/**
 * A hand-held scan's running totals and advice, from the frames it tracks.
 * Pure: the host feeds it each frame with the time it took, and asks for a
 * `HandheldStatus` when it reports.
 *
 * The advice reads the last `WINDOW` frames, about half a second, so one odd
 * frame does not flash a warning and a real problem shows within a moment.
 */

import { DEFAULT_TRACK_GATE, type HandheldFrame, type TrackGate } from '@monoclejs/fusion'
import type { HandheldAdvice, HandheldState, HandheldStatus } from './protocol'

/** Frames the advice looks back over. */
export const WINDOW = 15

/**
 * Under this conditioning the depth fixes the weakest motion less well than
 * the motion prior does (see `TrackOutcome.conditioning`): a bare wall or
 * floor fills the view.
 */
export const FLAT_CONDITIONING = 1

/** A frame counts as jumping when it moved this share of the gate's limit. */
const NEAR_JUMP_LIMIT = 0.8

interface Recent {
  status: HandheldFrame['status']
  residuals: number
  inlierShare: number
  jump: number
  jumpAngle: number
  conditioning: number
}

export class TrackingWatch {
  private frames = 0
  private fused = 0
  private unplaced = 0
  private relocalised = 0
  private recent: Recent[] = []
  /** Arrival time, cost, and colour of the frames tracked in the last second. */
  private timings: { at: number; ms: number; colour: boolean }[] = []
  private lost = false
  private settling = false

  constructor(private readonly gate: TrackGate = DEFAULT_TRACK_GATE) {}

  /**
   * One tracked frame; `lost` is the session's state after it, `colour`
   * whether it was tracked with its colour image.
   */
  add(frame: HandheldFrame, lost: boolean, at: number, ms: number, colour = false): void {
    this.frames++
    if (frame.fused) this.fused++
    if (frame.pose === null) this.unplaced++
    if (frame.relocalised) this.relocalised++
    this.lost = lost
    // Found again: good frames that are not fused yet are the settling wait.
    if (frame.relocalised) this.settling = true
    else if (frame.fused || lost) this.settling = false
    const outcome = frame.outcome
    if (outcome) {
      this.recent.push({
        status: frame.status,
        residuals: outcome.residuals,
        inlierShare: outcome.inlierShare,
        jump: outcome.jump,
        jumpAngle: outcome.jumpAngle,
        conditioning: outcome.conditioning,
      })
      if (this.recent.length > WINDOW) this.recent.shift()
    }
    this.timings.push({ at, ms, colour })
    while (this.timings.length > 0 && at - this.timings[0]!.at > 1000) this.timings.shift()
  }

  /** Whether tracking is lost or settling: what decides `state` while running. */
  get running(): Extract<HandheldState, 'tracking' | 'settling' | 'lost'> {
    if (this.lost) return 'lost'
    return this.settling ? 'settling' : 'tracking'
  }

  advice(): HandheldAdvice {
    if (this.lost) return 'lost'
    const recent = this.recent
    if (recent.length === 0) return 'none'
    const share = (test: (frame: Recent) => boolean) => recent.filter(test).length / recent.length
    const gate = this.gate
    const jumped = share(
      (f) =>
        f.status === 'failed' &&
        (f.jump > NEAR_JUMP_LIMIT * gate.maxJump ||
          f.jumpAngle > NEAR_JUMP_LIMIT * gate.maxJumpAngle),
    )
    if (jumped >= 1 / 3) return 'fast'
    const empty = share(
      (f) => f.residuals < 2 * gate.minResiduals || f.inlierShare < gate.failShare,
    )
    if (empty >= 1 / 2) return 'range'
    if (share((f) => f.conditioning < FLAT_CONDITIONING) >= 1 / 2) return 'flat'
    return 'none'
  }

  status(state: HandheldState, skipped: number, error: string | null = null): HandheldStatus {
    const timings = this.timings
    const span = timings.length > 1 ? (timings[timings.length - 1]!.at - timings[0]!.at) / 1000 : 0
    const fps = span > 0 ? (timings.length - 1) / span : 0
    const trackMs =
      timings.length > 0 ? timings.reduce((sum, t) => sum + t.ms, 0) / timings.length : 0
    return {
      state,
      advice: state === 'stopped' || state === 'failed' ? 'none' : this.advice(),
      frames: this.frames,
      fused: this.fused,
      unplaced: this.unplaced,
      relocalised: this.relocalised,
      skipped,
      fps: Math.round(fps * 10) / 10,
      trackMs: Math.round(trackMs * 10) / 10,
      colour: timings.filter((t) => t.colour).length * 2 > timings.length,
      error,
    }
  }
}
