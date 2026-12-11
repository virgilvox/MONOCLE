/**
 * A depth sensor plugged in: whether support is built, which sensors are
 * there, and a live stream from one of them. The stream runs as the sidecar's
 * `depth` job and ends when `stop` cancels it. While it runs, `stageDepth`
 * writes the sensor's depth beside a color frame staged in a scan session.
 *
 * App.vue creates one and provides it: the stream has to outlive the panel
 * that starts it, which unmounts when a scan begins.
 */

import type {
  DepthPreviewFrame,
  DepthPreviewNote,
  DepthSensorInfo,
  DepthSensorMeta,
  DepthSensorSource,
} from '@monoclejs/protocol'
import {
  getCurrentScope,
  inject,
  onScopeDispose,
  provide,
  ref,
  shallowRef,
  watch,
  type InjectionKey,
} from 'vue'
import { humanDeviceError } from '../lib/errors'

function messageOf(raw: unknown): string {
  return raw instanceof Error ? raw.message : String(raw)
}

export type DepthSensorStatus = 'idle' | 'checking' | 'starting' | 'streaming'

/** How long a scan waits for the sensor's first frame. A sensor stopped
 * uncleanly can take about 6 s; the sidecar gives up after 10. */
export const FIRST_FRAME_WAIT_MS = 12_000

export function useDepthSensor() {
  const status = ref<DepthSensorStatus>('idle')
  /** null until checked; false when the OpenNI2 runtime is not built. */
  const supported = ref<boolean | null>(null)
  const sensors = ref<DepthSensorInfo[]>([])
  const meta = shallowRef<DepthSensorMeta | null>(null)
  const frame = shallowRef<DepthPreviewFrame | null>(null)
  const error = ref<string | null>(null)
  const source = ref<DepthSensorSource>('openni2')
  /** The sensor last started (null: the first one listed). */
  const uri = ref<string | null>(null)
  /** Why depth could not be written for the last frame of a scan, if it could not. */
  const stageError = ref<string | null>(null)
  /** Color frames of the current scan with no depth close enough in time. */
  const framesWithoutDepth = ref(0)

  const unsubscribe = window.api.depth.onPreview((note: DepthPreviewNote) => {
    if (status.value !== 'starting' && status.value !== 'streaming') return
    if ('sensor' in note) {
      meta.value = note.sensor
      status.value = 'streaming'
    } else {
      frame.value = note
    }
  })
  if (getCurrentScope()) onScopeDispose(dispose)

  async function refresh(): Promise<void> {
    if (status.value !== 'idle') return
    status.value = 'checking'
    error.value = null
    try {
      const result = await window.api.depth.sensors()
      supported.value = result.runtime === 'ready'
      sensors.value = result.sensors
      if (result.error) error.value = humanDeviceError(result.error)
    } catch (raw) {
      error.value = humanDeviceError(messageOf(raw))
    } finally {
      if (status.value === 'checking') status.value = 'idle'
    }
  }

  /** Stream from the given source; the first listed sensor when no uri. */
  async function start(from: DepthSensorSource = 'openni2', sensorUri?: string): Promise<void> {
    if (status.value !== 'idle') return
    source.value = from
    uri.value = sensorUri ?? null
    status.value = 'starting'
    error.value = null
    meta.value = null
    frame.value = null
    try {
      await window.api.depth.stream(sensorUri ? { sensor: from, uri: sensorUri } : { sensor: from })
    } catch (raw) {
      error.value = humanDeviceError(messageOf(raw))
    } finally {
      status.value = 'idle'
      meta.value = null
      frame.value = null
    }
  }

  /**
   * Make sure the sensor is streaming, starting the last one used if it is
   * not. Resolves true once frames arrive; false (with `error` set) when the
   * stream fails or sends nothing within `timeoutMs`.
   */
  async function ensureStreaming(timeoutMs = FIRST_FRAME_WAIT_MS): Promise<boolean> {
    if (status.value === 'streaming') return true
    if (status.value === 'idle') void start(source.value, uri.value ?? undefined)
    const ok = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => finish(false), timeoutMs)
      const halt = watch(
        status,
        (now) => {
          if (now === 'streaming') finish(true)
          else if (now === 'idle') finish(false)
        },
        { immediate: true },
      )
      function finish(result: boolean): void {
        clearTimeout(timer)
        halt()
        resolve(result)
      }
    })
    if (!ok && !error.value) {
      error.value = 'The depth sensor sent no frames. Check it is plugged in, then try again.'
      await stop()
    }
    return ok
  }

  /** Clear the per-scan depth counters ahead of a scan. */
  function resetScan(): void {
    stageError.value = null
    framesWithoutDepth.value = 0
  }

  /**
   * Write the sensor's depth beside color frame `index` of the scan session.
   * `grabbedAt` is when the color frame was grabbed, in ms since the epoch.
   * Never throws: a failure is kept in `stageError` for the scan panel.
   */
  async function stageDepth(
    sessionId: string,
    index: number,
    grabbedAt: number,
    colorWidth: number,
    colorHeight: number,
  ): Promise<void> {
    try {
      const result = await window.api.depth.stage({
        sessionId,
        index,
        captureTime: grabbedAt / 1000,
        colorWidth,
        colorHeight,
      })
      if (result.validShare === 0) framesWithoutDepth.value += 1
      stageError.value = null
    } catch (raw) {
      framesWithoutDepth.value += 1
      stageError.value = humanDeviceError(messageOf(raw))
    }
  }

  async function stop(): Promise<void> {
    if (status.value === 'starting' || status.value === 'streaming') {
      await window.api.sidecar.cancel(['depth'])
    }
  }

  function dispose(): void {
    unsubscribe()
    void stop()
  }

  return {
    status,
    supported,
    sensors,
    meta,
    frame,
    error,
    source,
    uri,
    stageError,
    framesWithoutDepth,
    refresh,
    start,
    ensureStreaming,
    resetScan,
    stageDepth,
    stop,
    dispose,
  }
}

export type DepthSensor = ReturnType<typeof useDepthSensor>

const KEY: InjectionKey<DepthSensor> = Symbol('depth-sensor')

export function provideDepthSensor(sensor: DepthSensor): void {
  provide(KEY, sensor)
}

export function injectDepthSensor(): DepthSensor {
  const sensor = inject(KEY)
  if (!sensor) throw new Error('injectDepthSensor needs a sensor provided by App.vue')
  return sensor
}
