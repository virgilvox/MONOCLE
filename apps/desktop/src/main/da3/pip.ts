import { spawn } from 'node:child_process'

/**
 * Run pip from the bundled interpreter for the DA3 pack install, turning its
 * output into coarse progress lines. Node builtins only, like pack.ts.
 */

/** The pip output lines worth showing: what it is fetching, building or installing. */
const PROGRESS_LINE = /^\s*(Downloading|Installing collected packages|Collecting|Building)\b.*/

/** Longest progress message shown; pip's lines can carry whole URLs. */
const MAX_MESSAGE = 120

/** A progress message for one line of pip output, or null for a line not worth showing. */
export function pipProgressMessage(line: string): string | null {
  return PROGRESS_LINE.test(line) ? line.trim().slice(0, MAX_MESSAGE) : null
}

export interface PipRun {
  /** Working directory for the child. */
  cwd: string
  /** Aborting kills pip and rejects with 'cancelled'. */
  signal: AbortSignal
  /** Called with each progress message pip prints. */
  onProgress: (message: string) => void
}

/**
 * Run `<interpreter> -m pip <args>`, streaming its output as progress. Resolves
 * on exit code 0; rejects with 'cancelled' when the signal aborts, and with a
 * plain error naming the exit code otherwise.
 */
export function runPip(interpreter: string, args: string[], run: PipRun): Promise<void> {
  const { cwd, signal, onProgress } = run
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('cancelled'))
    const child = spawn(interpreter, ['-m', 'pip', ...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    })
    const onAbort = (): void => {
      child.kill()
    }
    signal.addEventListener('abort', onAbort, { once: true })

    const report = (buffer: Buffer): void => {
      for (const line of buffer.toString().split('\n')) {
        const message = pipProgressMessage(line)
        if (message) onProgress(message)
      }
    }
    child.stdout?.on('data', report)
    child.stderr?.on('data', report)

    child.on('error', (error) => {
      signal.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.on('exit', (code) => {
      signal.removeEventListener('abort', onAbort)
      if (signal.aborted) reject(new Error('cancelled'))
      else if (code === 0) resolve()
      else
        reject(
          new Error(
            `pip exited with code ${code}; the Depth Anything 3 stack may not build on this machine`,
          ),
        )
    })
  })
}
