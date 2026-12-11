/**
 * Turns a stream of text chunks into lines, and hands them out one at a time
 * to whoever is waiting. The board speaks in "\r\n"-terminated lines; serial
 * reads arrive in arbitrary chunks.
 */
export class LineQueue {
  private buffer = ''
  private readonly lines: string[] = []
  private waiters: ((line: string | null) => void)[] = []

  /** Add received text. Empty lines are dropped. */
  push(chunk: string): void {
    this.buffer += chunk
    let index: number
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '').trim()
      this.buffer = this.buffer.slice(index + 1)
      if (!line) continue
      const waiter = this.waiters.shift()
      if (waiter) waiter(line)
      else this.lines.push(line)
    }
  }

  /** The next line, or null when none arrives within the timeout. */
  next(timeoutMs: number): Promise<string | null> {
    const ready = this.lines.shift()
    if (ready !== undefined) return Promise.resolve(ready)
    return new Promise((resolve) => {
      const waiter = (line: string | null): void => {
        clearTimeout(timer)
        resolve(line)
      }
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter)
        resolve(null)
      }, timeoutMs)
      this.waiters.push(waiter)
    })
  }

  /** Forget lines nobody read yet (stale replies before a new command). */
  clear(): void {
    this.lines.length = 0
  }

  /** Wake every waiter with null (the port closed). */
  close(): void {
    for (const waiter of this.waiters.splice(0)) waiter(null)
  }
}
