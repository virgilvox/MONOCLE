/**
 * Which camera motions the tracker may solve for.
 *
 * - `free`: all six degrees of freedom (a hand-held camera).
 * - `turntable`: one rotation about a calibrated axis. The object turns in
 *   front of a fixed camera, so in the object's frame the camera turns about
 *   the same axis. Solving one angle instead of six is far better posed: a
 *   symmetric object cannot make the pose slide along its symmetry.
 *
 * A model is a basis of twists. The tracker sums the full 6x6 normal
 * equations as usual and projects them onto the basis (H' = B^T H B,
 * g' = B^T g), so the GPU kernels need no per-model variant.
 */

import { hIndex, G_OFFSET, PACKED_LENGTH, COST_OFFSET, COUNT_OFFSET } from '../math/normalEquations'
import { axisRotationTwist, type Twist } from '../math/se3'

export type MotionModel =
  | { kind: 'free' }
  | {
      kind: 'turntable'
      /** Unit direction of the rotation axis, in the volume's frame. */
      axis: [number, number, number]
      /** Any point on the axis, in the volume's frame. */
      point: [number, number, number]
    }

const UNIT: Twist[] = [0, 1, 2, 3, 4, 5].map((i) => {
  const t: Twist = [0, 0, 0, 0, 0, 0]
  t[i] = 1
  return t
})

export function subspaceBasis(model: MotionModel): Twist[] {
  if (model.kind === 'free') return UNIT
  return [axisRotationTwist(model.axis, model.point, 1)]
}

function isFree(basis: Twist[]): boolean {
  return basis === UNIT
}

/** Packed normal equations reduced to the basis, in the same packed layout. */
export function projectToSubspace(packed: Float64Array, basis: Twist[]): Float64Array {
  if (isFree(basis)) return packed
  const m = basis.length
  const out = new Float64Array(PACKED_LENGTH)
  const hb = (row: number, b: Twist): number => {
    let s = 0
    for (let c = 0; c < 6; c++) {
      const i = Math.min(row, c)
      const j = Math.max(row, c)
      s += packed[hIndex(i, j)] * b[c]
    }
    return s
  }
  for (let a = 0; a < m; a++) {
    for (let b = a; b < m; b++) {
      let s = 0
      for (let row = 0; row < 6; row++) s += basis[a][row] * hb(row, basis[b])
      out[hIndex(a, b)] = s
    }
    let g = 0
    for (let row = 0; row < 6; row++) g += basis[a][row] * packed[G_OFFSET + row]
    out[G_OFFSET + a] = g
  }
  out[COST_OFFSET] = packed[COST_OFFSET]
  out[COUNT_OFFSET] = packed[COUNT_OFFSET]
  return out
}

/** The full twist for a step in the basis' coordinates. */
export function liftStep(step: ArrayLike<number>, basis: Twist[]): Twist {
  const xi: Twist = [0, 0, 0, 0, 0, 0]
  for (let a = 0; a < basis.length; a++) {
    for (let c = 0; c < 6; c++) xi[c] += step[a] * basis[a][c]
  }
  return xi
}
