/**
 * Live depth inference statistics: a rolling median of per-frame model time and
 * the readout the Live depth view shows. Pure, so it tests without a worker.
 */

export type DepthBackend = 'webgpu' | 'wasm'

/** Median of the last `window` samples. Robust to the odd slow frame (a GC
 * pause, a shader recompile) in a way a mean is not. */
export class RollingMedian {
  private readonly samples: number[] = []

  constructor(private readonly window = 30) {}

  push(value: number): number {
    this.samples.push(value)
    if (this.samples.length > this.window) this.samples.shift()
    return this.value()
  }

  value(): number {
    const sorted = [...this.samples].sort((a, b) => a - b)
    const mid = sorted.length >> 1
    if (sorted.length === 0) return Number.NaN
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  }

  clear(): void {
    this.samples.length = 0
  }
}

const BACKEND_LABEL: Record<DepthBackend, string> = {
  webgpu: 'GPU (WebGPU)',
  wasm: 'CPU (WebAssembly)',
}

/** "GPU (WebGPU) 42 ms", or null until both the backend and a timing exist. */
export function inferenceReadout(
  backend: DepthBackend | null,
  medianMs: number | null,
): string | null {
  if (!backend || medianMs === null || !Number.isFinite(medianMs)) return null
  return `${BACKEND_LABEL[backend]} ${Math.round(medianMs)} ms`
}
