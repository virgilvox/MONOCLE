/**
 * The page's side of the fusion worker's calls: each call gets an id, and
 * the worker's `result` or `failed` with that id settles it. Pure apart
 * from the `post` it is given, so it is tested without a worker.
 */

import type {
  FusionMethod,
  FusionMethods,
  FusionReport,
  FusionRequest,
} from '../workers/fusion/protocol'

export type PostToWorker = (message: FusionRequest, transfer?: Transferable[]) => void

interface Waiting {
  resolve(value: unknown): void
  reject(error: Error): void
}

export class FusionClient {
  private readonly post: PostToWorker
  private next = 1
  private readonly waiting = new Map<number, Waiting>()

  constructor(post: PostToWorker) {
    this.post = post
  }

  /** Call a worker method; `transfer` moves buffers in the params rather than copying them. */
  call<M extends FusionMethod>(
    method: M,
    params: FusionMethods[M]['params'],
    transfer: Transferable[] = [],
  ): Promise<FusionMethods[M]['result']> {
    const id = this.next++
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject })
      try {
        this.post({ type: 'call', id, method, params }, transfer)
      } catch (cause) {
        this.waiting.delete(id)
        reject(cause instanceof Error ? cause : new Error(String(cause)))
      }
    })
  }

  /** Hand the worker the canvas it draws the live preview into. */
  showPreviewIn(canvas: OffscreenCanvas): void {
    this.post({ type: 'canvas', canvas }, [canvas])
  }

  /** Settle the call a report answers. Returns whether it answered one. */
  take(report: FusionReport): boolean {
    if (report.type !== 'result' && report.type !== 'failed') return false
    const waiting = this.waiting.get(report.id)
    if (!waiting) return false
    this.waiting.delete(report.id)
    if (report.type === 'result') waiting.resolve(report.value)
    else waiting.reject(new Error(report.message))
    return true
  }

  /** The worker is gone: nothing waiting will be answered. */
  failAll(message: string): void {
    for (const waiting of this.waiting.values()) waiting.reject(new Error(message))
    this.waiting.clear()
  }

  get pending(): number {
    return this.waiting.size
  }
}
