/**
 * A depth sensor plugged in: whether support is built, which sensors are
 * there, and a live preview stream from one of them. The stream runs as the
 * sidecar's `depth` job and ends when `stop` cancels it.
 */

import type {
  DepthPreviewFrame,
  DepthPreviewNote,
  DepthSensorInfo,
  DepthSensorMeta,
  DepthSensorSource,
} from '@monoclejs/protocol'
import { getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue'
import { humanDeviceError } from '../lib/errors'

function messageOf(raw: unknown): string {
  return raw instanceof Error ? raw.message : String(raw)
}

export type DepthSensorStatus = 'idle' | 'checking' | 'starting' | 'streaming'

export function useDepthSensor() {
  const status = ref<DepthSensorStatus>('idle')
  /** null until checked; false when the OpenNI2 runtime is not built. */
  const supported = ref<boolean | null>(null)
  const sensors = ref<DepthSensorInfo[]>([])
  const meta = shallowRef<DepthSensorMeta | null>(null)
  const frame = shallowRef<DepthPreviewFrame | null>(null)
  const error = ref<string | null>(null)
  const source = ref<DepthSensorSource>('openni2')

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
  async function start(from: DepthSensorSource = 'openni2', uri?: string): Promise<void> {
    if (status.value !== 'idle') return
    source.value = from
    status.value = 'starting'
    error.value = null
    meta.value = null
    frame.value = null
    try {
      await window.api.depth.stream(uri ? { sensor: from, uri } : { sensor: from })
    } catch (raw) {
      error.value = humanDeviceError(messageOf(raw))
    } finally {
      status.value = 'idle'
      meta.value = null
      frame.value = null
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

  return { status, supported, sensors, meta, frame, error, source, refresh, start, stop, dispose }
}
