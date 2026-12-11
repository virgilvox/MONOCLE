/**
 * Gauss-Newton normal equations for a 6-parameter pose, and their solve.
 *
 * The tracker sums `w * J^T J` and `w * J^T r` over every pixel. Only the 21
 * upper-triangle entries of the symmetric 6x6 are kept, in the same packed
 * order the GPU reduction writes, so CPU and GPU results compare entry for
 * entry:
 *
 *   [0..20]  H upper triangle, row by row (H00 H01 .. H05 H11 .. H55)
 *   [21..26] g = sum w * J * r
 *   [27]     sum w * r^2
 *   [28]     number of residuals counted
 */

import { symmetricEigen } from './eigen'

export const PACKED_LENGTH = 29
export const H_ENTRIES = 21
export const G_OFFSET = 21
export const COST_OFFSET = 27
export const COUNT_OFFSET = 28

/** Packed index of H(i, j) for i <= j. */
export function hIndex(i: number, j: number): number {
  return i * 6 - (i * (i - 1)) / 2 + (j - i)
}

export class NormalEquations {
  readonly packed = new Float64Array(PACKED_LENGTH)

  reset(): void {
    this.packed.fill(0)
  }

  /** Add one residual `r` with Jacobian row `j` (length n <= 6) and weight `w`. */
  add(j: ArrayLike<number>, r: number, w: number): void {
    const p = this.packed
    const n = j.length
    let k = 0
    for (let a = 0; a < 6; a++) {
      const ja = a < n ? j[a] * w : 0
      for (let b = a; b < 6; b++) {
        if (a < n && b < n) p[k] = p[k] + ja * j[b]
        k++
      }
      if (a < n) p[G_OFFSET + a] = p[G_OFFSET + a] + ja * r
    }
    p[COST_OFFSET] = p[COST_OFFSET] + w * r * r
    p[COUNT_OFFSET] = p[COUNT_OFFSET] + 1
  }

  addPacked(other: ArrayLike<number>): void {
    for (let i = 0; i < PACKED_LENGTH; i++) {
      this.packed[i] = this.packed[i] + other[i]
    }
  }

  get count(): number {
    return this.packed[COUNT_OFFSET]
  }

  get cost(): number {
    return this.packed[COST_OFFSET]
  }
}

/** H as a full row-major n x n matrix from packed entries (n = 6, or 1 for one parameter). */
export function unpackHessian(packed: ArrayLike<number>, n = 6): Float64Array {
  const h = new Float64Array(n * n)
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      const v = packed[hIndex(i, j)]
      h[i * n + j] = v
      h[j * n + i] = v
    }
  }
  return h
}

/**
 * Solve `(H + lambda * diag(H)) x = -g` by Cholesky. Returns null when the
 * damped matrix is not positive definite (too few residuals, or a direction
 * the data does not constrain).
 */
export function solveStep(packed: ArrayLike<number>, n = 6, lambda = 0): Float64Array | null {
  const a = unpackHessian(packed, n)
  for (let i = 0; i < n; i++) a[i * n + i] = a[i * n + i] * (1 + lambda)
  const rhs = new Float64Array(n)
  for (let i = 0; i < n; i++) rhs[i] = -packed[G_OFFSET + i]
  return choleskySolve(a, rhs, n)
}

/** Solve `A x = b` for symmetric positive-definite row-major `A`; null if it is not. */
export function choleskySolve(a: Float64Array, b: Float64Array, n: number): Float64Array | null {
  const l = new Float64Array(n * n)
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = a[i * n + j]
      for (let k = 0; k < j; k++) sum -= l[i * n + k] * l[j * n + k]
      if (i === j) {
        if (!(sum > 1e-12)) return null
        l[i * n + i] = Math.sqrt(sum)
      } else {
        l[i * n + j] = sum / l[j * n + j]
      }
    }
  }
  const y = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let sum = b[i]
    for (let k = 0; k < i; k++) sum -= l[i * n + k] * y[k]
    y[i] = sum / l[i * n + i]
  }
  const x = new Float64Array(n)
  for (let i = n - 1; i >= 0; i--) {
    let sum = y[i]
    for (let k = i + 1; k < n; k++) sum -= l[k * n + i] * x[k]
    x[i] = sum / l[i * n + i]
  }
  return x
}

/**
 * The smallest eigenvalue of symmetric row-major `A` (n x n). The tracker
 * uses it, scaled by the residual count, to tell a well-constrained pose from
 * one sliding along a plane or a cylinder.
 */
export function smallestEigenvalue(a: Float64Array, n: number): number {
  return symmetricEigen(a, n).values[0]
}
