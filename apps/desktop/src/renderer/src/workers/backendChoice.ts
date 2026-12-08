/** Which onnxruntime-web backend live depth runs on, tried in order. */
export type Backend = 'webgpu' | 'wasm'

/** Why one backend could not open. */
export type OpenFailure = { reason: 'missing-model' | 'init-failed'; message: string }

/**
 * Open the first backend in `attempts` that works and report which one it was.
 * Each attempt is tried even after a missing model: WebGPU and wasm load
 * different model files (fp16 and fp32), so one can exist without the other.
 * When every attempt fails, the last failure is returned.
 */
export async function openFirstBackend<S>(
  attempts: readonly Backend[],
  open: (backend: Backend) => Promise<{ session: S } | OpenFailure>,
): Promise<{ session: S; backend: Backend } | OpenFailure> {
  let lastFailure: OpenFailure = { reason: 'init-failed', message: 'no backend' }
  for (const backend of attempts) {
    const opened = await open(backend)
    if ('session' in opened) return { session: opened.session, backend }
    lastFailure = opened
  }
  return lastFailure
}
