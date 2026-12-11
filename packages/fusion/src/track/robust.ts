/**
 * Robust weights for iteratively reweighted least squares. Each returns the
 * weight w(r) that multiplies a residual's row in the normal equations, so a
 * pixel far from the model (an occluder, a hand, a moved object) pulls less.
 */

export type RobustKind = 'none' | 'huber' | 'cauchy' | 'tukey'

export interface RobustLoss {
  kind: RobustKind
  /** Scale in metres: Huber's corner, Cauchy's c, Tukey's cut-off. */
  scale: number
}

export function robustWeight(loss: RobustLoss, r: number): number {
  const a = Math.abs(r)
  const c = loss.scale
  switch (loss.kind) {
    case 'none':
      return 1
    case 'huber':
      return a <= c ? 1 : c / a
    case 'cauchy': {
      const q = r / c
      return 1 / (1 + q * q)
    }
    case 'tukey': {
      if (a >= c) return 0
      const q = r / c
      const t = 1 - q * q
      return t * t
    }
  }
}
