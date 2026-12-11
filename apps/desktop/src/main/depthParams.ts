import type { DepthStreamParams } from '@monoclejs/protocol'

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
