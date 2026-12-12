import type { SensorRelayStartRequest } from '../../shared/sensorRelay'

const SOURCES: readonly SensorRelayStartRequest['sensor'][] = ['openni2', 'fake']
/** OpenNI2 uris are short ("2bc5/0403@0/11"); anything long is not one. */
const MAX_URI = 256

/**
 * Check a renderer's request to start the relay: a known sensor source, a
 * sane uri if given, and a session id string if it should record. Fields
 * it does not name are dropped, never passed to the helper.
 */
export function sensorRelayRequest(request: unknown): SensorRelayStartRequest {
  if (typeof request !== 'object' || request === null) {
    throw new Error('sensor relay expects a request object')
  }
  const { sensor, uri, sessionId, scene } = request as Record<string, unknown>
  if (!SOURCES.includes(sensor as SensorRelayStartRequest['sensor'])) {
    throw new Error(`sensor relay sensor must be one of ${SOURCES.join(', ')}`)
  }
  if (uri !== undefined && (typeof uri !== 'string' || uri.length === 0 || uri.length > MAX_URI)) {
    throw new Error('sensor relay uri must be a short string')
  }
  if (sessionId !== undefined && (typeof sessionId !== 'string' || sessionId.length === 0)) {
    throw new Error('sensor relay session id must be a string')
  }
  if (scene !== undefined && (scene !== 'turntable' || sensor !== 'fake')) {
    throw new Error('only the simulated sensor takes a scene, and it knows only turntable')
  }
  return {
    sensor: sensor as SensorRelayStartRequest['sensor'],
    ...(uri === undefined ? {} : { uri: uri as string }),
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
