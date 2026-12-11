import type { DepthStreamParams } from '@monoclejs/protocol'
import type { DepthStageRequest } from '../shared/ipc'

const SOURCES = ['openni2', 'fake'] as const

/**
 * Check a renderer's depth stream request before it reaches the sidecar: a
 * known sensor source and, if given, a sensor uri string of sane length.
 */
export function depthStreamParams(request: unknown): DepthStreamParams {
  if (typeof request !== 'object' || request === null) {
    throw new Error('depth stream expects a request object')
  }
  const { sensor, uri } = request as Record<string, unknown>
  if (!SOURCES.includes(sensor as (typeof SOURCES)[number])) {
    throw new Error(`depth stream sensor must be one of ${SOURCES.join(', ')}`)
  }
  if (uri !== undefined && (typeof uri !== 'string' || uri.length === 0 || uri.length > 256)) {
    throw new Error('depth stream uri must be a short string')
  }
  return uri === undefined
    ? { sensor: sensor as DepthStreamParams['sensor'] }
    : { sensor: sensor as DepthStreamParams['sensor'], uri }
}

/**
 * Check a renderer's depth stage request: a session id string, a frame index,
 * a capture time, and a color size, all plain finite numbers in range.
 */
export function depthStageRequest(request: unknown): DepthStageRequest {
  if (typeof request !== 'object' || request === null) {
    throw new Error('depth stage expects a request object')
  }
  const r = request as Record<string, unknown>
  if (typeof r.sessionId !== 'string' || r.sessionId.length === 0) {
    throw new Error('depth stage needs a session id')
  }
  const whole = (value: unknown, max: number): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
  if (!whole(r.index, 1_000_000)) throw new Error('depth stage index must be a frame number')
  if (
    !whole(r.colorWidth, 16_384) ||
    !whole(r.colorHeight, 16_384) ||
    !r.colorWidth ||
    !r.colorHeight
  ) {
    throw new Error('depth stage needs the color frame size')
  }
  if (typeof r.captureTime !== 'number' || !Number.isFinite(r.captureTime) || r.captureTime <= 0) {
    throw new Error('depth stage needs the capture time')
  }
  if (r.still !== undefined && typeof r.still !== 'boolean') {
    throw new Error('depth stage still must be true or false')
  }
  return {
    sessionId: r.sessionId,
    index: r.index,
    captureTime: r.captureTime,
    colorWidth: r.colorWidth,
    colorHeight: r.colorHeight,
    ...(r.still === undefined ? {} : { still: r.still }),
  }
}
