/**
 * Types the sensor relay shares across processes: the relay (a utility
 * process), main, the preload bridge, and the renderer's fusion worker.
 *
 * Frames travel from the relay to the worker over a MessagePort that main
 * hands the renderer, so the main process's JavaScript thread is never on
 * the frame path. Status travels relay -> main -> renderer over IPC.
 */

/** The depth sensor the helper opened. */
export interface SensorMeta {
  name: string
  uri: string
  width: number
  height: number
  /** 3x3 pinhole, row-major rows. */
  k: number[][]
}

/** A colour image as a file holds it, and its size. */
export interface EncodedImage {
  type: 'image/jpeg' | 'image/png'
  width: number
  height: number
  /** The file's bytes, in a buffer of their own. */
  data: Uint8Array<ArrayBuffer>
}

/** One depth frame as the sensor delivered it. */
export interface DepthFrameMessage {
  index: number
  deviceTimeUs: number
  /** Seconds since the epoch when the helper read the frame. */
  hostTime: number
  width: number
  height: number
  /** Millimetres, 0 = no reading. */
  depth: Uint16Array
  /**
   * The colour image registered to this depth (seen from the depth camera),
   * when the sensor sends one: a replayed recording does, OpenNI2 sensors do
   * not.
   */
  colour?: EncodedImage
}

/** Per-frame facts known outside the sensor, written into the recording.
 * The helper is told them too: the simulated sensor's turntable follows the
 * angle. */
export interface FrameTags {
  /** The turntable's angle in degrees while the frame was taken. */
  degrees?: number
}

export interface RelayStats {
  /** Frames read from the helper. */
  received: number
  /** Frames the sensor numbered but the relay never received. */
  missed: number
  /** Frames per second over the last report interval; in the final report, over the whole run. */
  fps: number
  recorded: number
  /** The most frames waiting for the disk at once. */
  recordPeakQueue: number
}

export interface RecordingSummary {
  dir: string
  frames: number
  startedAt: string
  endedAt: string
  /** Frames left out because the disk fell too far behind. */
  dropped: number
  /** Why recording stopped early, if it did. */
  error?: string
}

export type RelayEvent =
  | { kind: 'meta'; meta: SensorMeta }
  | { kind: 'stats'; stats: RelayStats }
  | { kind: 'error'; message: string }
  | { kind: 'stopped'; stats: RelayStats; recording: RecordingSummary | null }

/** What the simulated sensor shows: a turntable turns its object to the
 * angle in the frame tags, so the depth turntable runs without hardware. */
export type SimulatedScene = 'turntable'

/** What the renderer asks for when it starts the relay. */
export interface SensorRelayStartRequest {
  sensor: 'openni2' | 'fake'
  uri?: string
  /** For the simulated sensor only; its default scene otherwise. */
  scene?: SimulatedScene
  /** Record every frame into this capture session's folder. */
  sessionId?: string
}

/** Files of a session's recording the page asks for, to rebuild a scan. */
export interface RecordingReadRequest {
  sessionId: string
  /** The take's folder in the session, as `record` named it. */
  folder: string
  /** In the folder: `frames.jsonl`, `recording.json`, `depth/000000.png`, `color/000000.jpg`. */
  files: string[]
}

/** Messages on the frames port, relay to worker. */
export type FramePortMessage =
  { type: 'meta'; meta: SensorMeta } | { type: 'frame'; frame: DepthFrameMessage } | { type: 'end' }

/**
 * The preload bridge re-posts the frames port to the page as a window
 * message with this type, since a MessagePort cannot cross the context
 * bridge as an argument.
 */
export const SENSOR_PORT_MESSAGE = 'monocle:sensor-port'

/** What stopping the relay reports: totals, and the recording if there was one. */
export interface RelayStopResult {
  stats: RelayStats
  recording: RecordingSummary | null
}
