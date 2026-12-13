/**
 * The depth sensor through the relay: full-rate frames into the fusion
 * worker, optionally recorded into a capture session. Replaces the sidecar's
 * 5 Hz preview stream for scans that fuse live (docs/FUSION-PLAN.md).
 *
 * Main hands the frames port to the page as a window message; this hands it
 * on to the worker, so frames never touch the page's main thread. `fusion`
 * makes calls into the worker (begin a scan, fuse a stop, mesh it), and
 * `onReport` hears what the worker says unprompted (a hand-held scan's
 * tracking status).
 */

import {
  getCurrentScope,
  inject,
  type InjectionKey,
  onScopeDispose,
  provide,
  ref,
  shallowRef,
} from 'vue'
import {
  type FrameTags,
  type RecordingSummary,
  type RelayEvent,
  type RelayStats,
  SENSOR_PORT_MESSAGE,
  type SensorMeta,
  type SensorRelayStartRequest,
} from '../../../shared/sensorRelay'
import type { FrameStreamStats } from '../lib/frameStream'
import { humanDeviceError } from '../lib/errors'
import { FusionClient } from '../lib/fusionClient'
import type { FusionReport, FusionRequest } from '../workers/fusion/protocol'

export type SensorRelayStatus = 'idle' | 'starting' | 'streaming' | 'stopping'

/** The parts of a Worker this uses, so tests can stand one in. */
export interface WorkerLike {
  postMessage(message: FusionRequest, transfer: Transferable[]): void
  onmessage: ((event: MessageEvent<FusionReport>) => void) | null
  terminate(): void
}

function createFusionWorker(): WorkerLike {
  return new Worker(new URL('../workers/fusionWorker.ts', import.meta.url), {
    type: 'module',
    name: 'fusion',
  })
}

/** Chromium's MediaStreamTrackProcessor, which TypeScript types for workers only. */
type TrackProcessorClass = new (init: { track: MediaStreamTrack; maxBufferSize?: number }) => {
  readable: ReadableStream<VideoFrame>
}

export function useSensorRelay(createWorker: () => WorkerLike = createFusionWorker) {
  const status = ref<SensorRelayStatus>('idle')
  const meta = shallowRef<SensorMeta | null>(null)
  /** The relay's view: what it read from the sensor and recorded. */
  const relayStats = shallowRef<RelayStats | null>(null)
  /** The worker's view: what arrived, how late, and what went missing. */
  const workerStats = shallowRef<FrameStreamStats | null>(null)
  const recording = shallowRef<RecordingSummary | null>(null)
  const error = ref<string | null>(null)
  let worker: WorkerLike | null = null
  let colourTrack: MediaStreamTrack | null = null
  const listeners = new Set<(report: FusionReport) => void>()
  const fusion = new FusionClient((message, transfer = []) =>
    ensureWorker().postMessage(message, transfer),
  )

  const onWindowMessage = (event: MessageEvent): void => {
    if (event.source !== window || event.data?.type !== SENSOR_PORT_MESSAGE) return
    const port = event.ports[0]
    if (!port) return
    ensureWorker().postMessage({ type: 'port', port }, [port])
  }
  window.addEventListener('message', onWindowMessage)

  const unsubscribe = window.api.sensorRelay.onEvent((event: RelayEvent) => {
    if (event.kind === 'meta') {
      meta.value = event.meta
      if (status.value === 'starting') status.value = 'streaming'
    } else if (event.kind === 'stats') {
      relayStats.value = event.stats
    } else if (event.kind === 'error') {
      error.value = humanDeviceError(event.message)
    } else {
      relayStats.value = event.stats
      recording.value = event.recording
      status.value = 'idle'
    }
  })
  if (getCurrentScope()) onScopeDispose(dispose)

  function ensureWorker(): WorkerLike {
    if (worker) return worker
    const created = createWorker()
    created.onmessage = (event) => {
      const report = event.data
      if (report.type === 'stats') workerStats.value = report.stats
      else if (!fusion.take(report)) for (const listener of listeners) listener(report)
    }
    worker = created
    return created
  }

  /** Start streaming; with a session id, every frame is recorded into it. */
  async function start(request: SensorRelayStartRequest): Promise<void> {
    if (status.value !== 'idle') return
    status.value = 'starting'
    error.value = null
    meta.value = null
    relayStats.value = null
    workerStats.value = null
    recording.value = null
    try {
      await window.api.sensorRelay.start(request)
    } catch (raw) {
      error.value = humanDeviceError(raw instanceof Error ? raw.message : String(raw))
      status.value = 'idle'
    }
  }

  /** Stop streaming; resolves once any recording is closed. */
  async function stop(): Promise<RecordingSummary | null> {
    if (status.value === 'idle') return null
    status.value = 'stopping'
    try {
      const result = await window.api.sensorRelay.stop()
      if (result) {
        relayStats.value = result.stats
        recording.value = result.recording
      }
    } finally {
      status.value = 'idle'
    }
    return recording.value
  }

  function setTags(tags: FrameTags): Promise<void> {
    return window.api.sensorRelay.setTags(tags)
  }

  /** Record the stream into a capture session from now; resolves the take's folder name. */
  function record(sessionId: string): Promise<string> {
    return window.api.sensorRelay.record(sessionId)
  }

  /**
   * Stop recording, the stream going on. The summary, or null when nothing
   * recorded. When the stream stopped first (the sensor went away, a replay
   * ended), its stop closed the take, and the summary is the one it reported.
   */
  async function endRecording(): Promise<RecordingSummary | null> {
    const summary = await window.api.sensorRelay.endRecording()
    if (summary) recording.value = summary
    return summary ?? (status.value === 'idle' ? recording.value : null)
  }

  /** Hear the worker's unprompted reports. Returns a function that stops. */
  function onReport(listener: (report: FusionReport) => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  /**
   * Send the colour webcam's frames (`stream`, the Astra Pro's own colour
   * camera) to the worker, which pairs them with depth frames by time; null
   * stops them. Without MediaStreamTrackProcessor depth goes on alone.
   */
  function feedColour(stream: MediaStream | null): void {
    colourTrack?.stop()
    colourTrack = null
    const track = stream?.getVideoTracks()[0]
    const Processor = (globalThis as { MediaStreamTrackProcessor?: TrackProcessorClass })
      .MediaStreamTrackProcessor
    if (!track || !Processor) {
      if (worker) worker.postMessage({ type: 'colour', readable: null }, [])
      return
    }
    colourTrack = track.clone()
    const { readable } = new Processor({ track: colourTrack, maxBufferSize: 2 })
    ensureWorker().postMessage({ type: 'colour', readable }, [readable as unknown as Transferable])
  }

  function dispose(): void {
    colourTrack?.stop()
    colourTrack = null
    unsubscribe()
    window.removeEventListener('message', onWindowMessage)
    void stop()
    worker?.terminate()
    worker = null
    listeners.clear()
    fusion.failAll('The fusion worker was closed.')
  }

  return {
    status,
    meta,
    relayStats,
    workerStats,
    recording,
    error,
    fusion,
    start,
    stop,
    feedColour,
    setTags,
    record,
    endRecording,
    onReport,
    dispose,
  }
}

export type SensorRelay = ReturnType<typeof useSensorRelay>

const KEY: InjectionKey<SensorRelay> = Symbol('sensor-relay')

export function provideSensorRelay(relay: SensorRelay): void {
  provide(KEY, relay)
}

export function injectSensorRelay(): SensorRelay {
  const relay = inject(KEY)
  if (!relay) throw new Error('injectSensorRelay needs a relay provided by App.vue')
  return relay
}
