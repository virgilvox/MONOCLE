/**
 * Job kinds and error-kind tags shared by the main process and the renderer.
 *
 * The sidecar runs reconstruct, media import, and live reconstruct as separate
 * jobs. The renderer cancels by kind; main maps a kind to the job ids it has
 * running.
 *
 * Electron passes only an error's message across IPC, so main prefixes the
 * sidecar's failure kind as `[kind] ` and the renderer reads it back here.
 */

export type JobKind = 'reconstruct' | 'import' | 'live' | 'calibrate' | 'depth'

export const JOB_KINDS: readonly JobKind[] = ['reconstruct', 'import', 'live', 'calibrate', 'depth']

const TAG = /^\[([a-z][a-z-]*)\]\s*/

/** `[kind] message`, the form main rethrows a typed sidecar failure in. */
export function tagError(kind: string, message: string): string {
  return `[${kind}] ${message}`
}

/** Split a tagged message into its kind (null when untagged) and the rest. */
export function readErrorTag(message: string): { kind: string | null; detail: string } {
  const match = TAG.exec(message)
  if (!match) return { kind: null, detail: message }
  return { kind: match[1]!, detail: message.slice(match[0].length) }
}

/** True for a value the renderer may pass as a list of job kinds to cancel. */
export function isJobKindList(value: unknown): value is JobKind[] {
  return Array.isArray(value) && value.every((kind) => JOB_KINDS.includes(kind as JobKind))
}
