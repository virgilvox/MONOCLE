/**
 * Error humanization for the renderer. A sidecar rejection reaches the UI
 * wrapped twice: Electron prefixes "Error invoking remote method '<channel>': "
 * and the rejection itself carries its class name ("RpcError: "). The helpers
 * here strip that plumbing and map known failures to plain guidance, so the raw
 * wrapper never lands in front of the user (the full text stays in the logs).
 */

import { readErrorTag } from '../../../shared/jobs'

/** Electron's wrapper around an invoke handler that rejected. */
const IPC_WRAPPER = /^Error invoking remote method '[^']+':\s*/
/** A leading error-class name, e.g. "RpcError: " or a bare "Error: ". */
const CLASS_PREFIX = /^(?:[A-Za-z_$][\w$]*)?Error:\s*/

/**
 * Strip the Electron IPC wrapper and any leading error-class names from a
 * rejection message, leaving the underlying detail. Idempotent, so a message
 * that is already clean passes through unchanged.
 */
export function unwrapIpcError(message: string): string {
  let detail = message.trim().replace(IPC_WRAPPER, '')
  // Class names can nest ("Error: RpcError: ..."), so strip until none remain.
  while (CLASS_PREFIX.test(detail)) detail = detail.replace(CLASS_PREFIX, '')
  return detail.trim()
}

/** Guidance per sidecar failure kind (see ErrorKind in @monoclejs/protocol). */
const RECONSTRUCT_GUIDANCE: Record<string, string> = {
  'no-frames': 'No frames to reconstruct yet. Capture a scan or import a video or photos first.',
  'too-few-frames': 'That capture is too short. Capture a longer sweep around the object.',
  'empty-result':
    'That capture produced no geometry. Try a slower sweep with more overlap and texture.',
  'missing-component':
    'This method needs components that are not installed in this build. Try the default method.',
  'missing-model':
    'A model the scan needs is not on this computer and could not be downloaded. Connect to the internet and try again.',
  'bad-media': 'That video or folder could not be read. Try another file, or export it as MP4.',
  'out-of-memory':
    'The scan needed more memory than the GPU had free. Close other apps and try again, or pick a lighter method in Advanced.',
  timeout:
    'The reconstruction took too long and was stopped. Try fewer frames, or a faster method in Advanced.',
  'no-poses':
    'This depth recording has no camera positions. Turn on Markerless tracking (experimental) in Settings to estimate them from the depth, or record with an app that saves them, such as Stray Scanner.',
}

/** Where a turntable turned the object, the hand-held advice does not apply. */
const TURNTABLE_GUIDANCE: Record<string, string> = {
  'too-few-frames': 'Too few views were captured. Let the turntable finish a full turn.',
  'empty-result':
    'That scan produced no geometry. Check the object sits in the middle of the platform and is lit evenly, then scan again.',
}

/** How the capture was made, where that changes the advice. */
export interface ErrorContext {
  /** A Ciclop's turntable turned the object. */
  onTurntable?: boolean
}

/**
 * Turn a raw reconstruction error into one plain, actionable sentence. A failure
 * the sidecar typed (`[kind] ...`, see shared/jobs.ts) maps by kind; older or
 * untyped messages fall back to matching known wording; anything else keeps its
 * unwrapped detail behind a friendly lead-in instead of the raw wrapped string.
 */
export function humanReconstructError(raw: string, context: ErrorContext = {}): string {
  const { kind, detail } = readErrorTag(unwrapIpcError(raw))
  // The sidecar names the in-app fix for a missing pack ("Download it in
  // Settings"); that beats the generic line, which would point at the very
  // method that failed.
  if (kind === 'missing-component' && /\bin Settings\b/.test(detail)) return detail
  const guidance = kind
    ? ((context.onTurntable ? TURNTABLE_GUIDANCE[kind] : undefined) ?? RECONSTRUCT_GUIDANCE[kind])
    : undefined
  if (guidance) return guidance
  const m = detail.toLowerCase()
  if (m.includes('no frames'))
    return 'No frames to reconstruct yet. Capture a scan or import a video or photos first.'
  if (m.includes('timed out'))
    return 'The reconstruction took too long and was stopped. Try fewer frames, or a faster method in Advanced.'
  if (m.includes('empty mesh'))
    return 'That capture produced no geometry. Try a slower sweep with more overlap and texture.'
  if (m.includes('gaussian') && m.includes('checkpoint'))
    return 'Gaussian splats need the giant Depth Anything 3 checkpoint. Choose it in Advanced.'
  if (m.includes('open3d') || m.includes('no module named') || m.includes('not installed'))
    return 'This method needs components that are not installed in this build. Try the default method.'
  if (!detail) return 'Reconstruction failed.'
  return `Reconstruction failed: ${detail}`
}

/**
 * Turn a failed Ciclop calibration into one sentence. The sidecar's calibration
 * messages already say what was wrong and what to check, so they are kept,
 * minus the plumbing.
 */
export function humanCalibrationError(raw: string): string {
  const { detail } = readErrorTag(unwrapIpcError(raw))
  if (!detail) return 'The calibration failed.'
  const sentence = detail.charAt(0).toUpperCase() + detail.slice(1)
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`
}

/**
 * Turn a depth sensor failure into one sentence. The sidecar's device errors
 * say what to check (the cable, the build), so the detail is kept.
 */
export function humanDeviceError(raw: string): string {
  const { kind, detail } = readErrorTag(unwrapIpcError(raw))
  if (kind === 'missing-component' && /OpenNI2/.test(detail)) {
    return 'Live depth cameras work in the Mac app for Apple Silicon for now. Import a recording from the depth camera instead.'
  }
  if (!detail) return 'The depth sensor failed.'
  const sentence = detail.charAt(0).toUpperCase() + detail.slice(1)
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`
}

/**
 * True when a pack install rejection reports a user cancel rather than a
 * failure. Cancels arrive in two vocabularies: 'cancelled' from runPip and the
 * pre-request abort check, and Node's AbortError ('The operation was aborted')
 * when the abort signal fires mid stream during the weights download.
 */
export function isDa3CancelMessage(raw: string): boolean {
  return /cancel|abort/i.test(raw)
}

/**
 * Turn a Depth Anything 3 pack install error into plain guidance. The install
 * is a large download plus a pip install, so the likely failures are the
 * network, disk space, and pip itself.
 */
export function humanDa3InstallError(raw: string): string {
  const detail = unwrapIpcError(raw)
  const m = detail.toLowerCase()
  if (
    m.includes('network') ||
    m.includes('fetch failed') ||
    m.includes('getaddrinfo') ||
    m.includes('enotfound') ||
    m.includes('econnreset') ||
    m.includes('econnrefused') ||
    m.includes('etimedout') ||
    m.includes('offline')
  )
    return 'The download failed on a network problem. Check your connection and try again.'
  if (m.includes('enospc') || m.includes('no space') || m.includes('disk full'))
    return 'There is not enough disk space for the pack. Free some space and try again.'
  if (m.includes('pip'))
    return 'Installing the Python components failed. Check the Diagnostics log, then try again.'
  if (!detail) return 'The pack install failed.'
  return `The pack install failed: ${detail}`
}

/** True when a job failed because the user cancelled it (typed by the sidecar
 * or main as `[cancelled]`), whatever its message says. */
export function isCancelError(raw: string): boolean {
  return readErrorTag(unwrapIpcError(raw)).kind === 'cancelled'
}

/**
 * What to show for a reconstruction or import that rejected: null for a user
 * cancel, which is not a failure, else one plain sentence.
 */
export function reconstructFailure(cause: unknown, context: ErrorContext = {}): string | null {
  const message = cause instanceof Error ? cause.message : String(cause)
  return isCancelError(message) ? null : humanReconstructError(message, context)
}

/**
 * Turn a failed camera start into one sentence. getUserMedia rejects with a
 * DOMException whose name says what went wrong; its message is browser text
 * ("Permission denied", "Requested device not found") or empty.
 */
export function humanCameraError(cause: unknown): string {
  const name =
    typeof cause === 'object' && cause !== null && 'name' in cause
      ? String((cause as { name: unknown }).name)
      : ''
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'MONOCLE is not allowed to use the camera. Allow it in your system privacy settings, then start the camera again.'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'That camera is not connected, or cannot run at the size this scanner needs. Pick another one.'
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera did not start: another app may be using it. Close that app, or unplug the camera and plug it back in.'
    default: {
      const message = cause instanceof Error ? cause.message : String(cause ?? '')
      return message ? `The camera did not start: ${message}` : 'The camera did not start.'
    }
  }
}
