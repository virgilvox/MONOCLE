/**
 * Eigen-decomposition of small symmetric matrices by cyclic Jacobi rotations:
 * plenty for the 3x3 covariances of plane fits and the 6x6 tracking
 * matrices, exact to rounding, and free of dependencies.
 */

export interface SymmetricEigen {
  /** Ascending. */
  values: number[]
  /** `vectors[i]` is the unit eigenvector of `values[i]`. */
  vectors: number[][]
}

/** Decompose symmetric row-major `a` (n x n). */
export function symmetricEigen(a: ArrayLike<number>, n: number): SymmetricEigen {
  const m = Float64Array.from(a)
  // v holds the eigenvectors as columns.
  const v = new Float64Array(n * n)
  for (let i = 0; i < n; i++) v[i * n + i] = 1
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0
    let scale = 0
    for (let p = 0; p < n; p++) {
      scale += m[p * n + p] ** 2
      for (let q = p + 1; q < n; q++) off += m[p * n + q] ** 2
    }
    if (off <= 1e-30 * Math.max(scale, 1e-300)) break
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = m[p * n + q]
        if (apq === 0) continue
        const tau = (m[q * n + q] - m[p * n + p]) / (2 * apq)
        const t = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau))
        const c = 1 / Math.sqrt(1 + t * t)
        const s = t * c
        for (let k = 0; k < n; k++) {
          const mkp = m[k * n + p]
          const mkq = m[k * n + q]
          m[k * n + p] = c * mkp - s * mkq
          m[k * n + q] = s * mkp + c * mkq
        }
        for (let k = 0; k < n; k++) {
          const mpk = m[p * n + k]
          const mqk = m[q * n + k]
          m[p * n + k] = c * mpk - s * mqk
          m[q * n + k] = s * mpk + c * mqk
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k * n + p]
          const vkq = v[k * n + q]
          v[k * n + p] = c * vkp - s * vkq
          v[k * n + q] = s * vkp + c * vkq
        }
      }
    }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((i, j) => m[i * n + i] - m[j * n + j])
  return {
    values: order.map((i) => m[i * n + i]),
    vectors: order.map((i) => Array.from({ length: n }, (_, r) => v[r * n + i])),
  }
}
