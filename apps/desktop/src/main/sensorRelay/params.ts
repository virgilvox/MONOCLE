import type { SensorRelayStartRequest } from '../../shared/sensorRelay'
import { depthStreamParams } from '../depthParams'

/**
 * Check a renderer's request to start the relay: a known sensor source, a
 * sane uri if given, and a session id string if it should record.
 */
export function sensorRelayRequest(request: unknown): SensorRelayStartRequest {
  const { sensor, uri } = depthStreamParams(request)
  const { sessionId, scene } = request as Record<string, unknown>
  if (sessionId !== undefined && (typeof sessionId !== 'string' || sessionId.length === 0)) {
    throw new Error('sensor relay session id must be a string')
  }
  if (scene !== undefined && (scene !== 'turntable' || sensor !== 'fake')) {
    throw new Error('only the simulated sensor takes a scene, and it knows only turntable')
  }
  return {
    sensor,
    ...(uri === undefined ? {} : { uri }),
    ...(sessionId === undefined ? {} : { sessionId: sessionId as string }),
    ...(scene === undefined ? {} : { scene }),
  }
}

/** Check the tags a renderer attaches to the frames being recorded. */
export function frameTags(tags: unknown): { degrees?: number } {
  if (typeof tags !== 'object' || tags === null) throw new Error('frame tags must be an object')
  const { degrees } = tags as Record<string, unknown>
  if (degrees === undefined) return {}
  if (typeof degrees !== 'number' || !Number.isFinite(degrees) || Math.abs(degrees) > 1e6) {
    throw new Error('frame tag degrees must be a finite number')
  }
  return { degrees }
}
