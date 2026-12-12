/**
 * The fusion worker's GPU device: asked for once, and again after it is lost.
 * Null where WebGPU is missing or refuses.
 */

export class WorkerGpu {
  private pending: Promise<GPUDevice | null> | null = null
  private current: GPUDevice | null | undefined
  private readonly lostListeners: (() => void)[] = []

  /** The device once asked for: undefined until then, null where there is none. */
  get known(): GPUDevice | null | undefined {
    return this.current
  }

  /** Called when the device is lost; the next `device()` asks for a new one. */
  onLost(listener: () => void): void {
    this.lostListeners.push(listener)
  }

  device(): Promise<GPUDevice | null> {
    if (!this.pending) {
      const pending = this.request().catch(() => null)
      this.pending = pending
      void pending.then((found) => {
        if (this.pending === pending) this.current = found
      })
    }
    return this.pending
  }

  private async request(): Promise<GPUDevice | null> {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) return null
    // A 256^3 volume and its mesh index are 64 MiB each; ask for what the
    // adapter allows rather than the 128 MiB default binding limit.
    const created = await adapter.requestDevice({
      requiredLimits: {
        maxBufferSize: adapter.limits.maxBufferSize,
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      },
    })
    void created.lost.then(() => {
      this.pending = null
      this.current = undefined
      for (const listener of this.lostListeners) listener()
    })
    return created
  }
}
