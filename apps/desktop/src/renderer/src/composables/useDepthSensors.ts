/**
 * The depth sensors plugged in, as the sidecar lists them, and whether this
 * build can open them at all (the OpenNI2 runtime). Streaming goes through
 * the sensor relay (useSensorRelay), not through here.
 *
 * App.vue creates one and provides it, so the list outlives the panels.
 */

import type { DepthSensorInfo } from '@monoclejs/protocol'
import { inject, provide, ref, type InjectionKey } from 'vue'
import { humanDeviceError } from '../lib/errors'

export type DepthSensorsStatus = 'idle' | 'checking'

export function useDepthSensors() {
  const status = ref<DepthSensorsStatus>('idle')
  /** null until checked; false when the OpenNI2 runtime is not built. */
  const supported = ref<boolean | null>(null)
  const sensors = ref<DepthSensorInfo[]>([])
  const error = ref<string | null>(null)

  /** Ask the sidecar which sensors are plugged in. Once at a time. */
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
      error.value = humanDeviceError(raw instanceof Error ? raw.message : String(raw))
    } finally {
      status.value = 'idle'
    }
  }

  return { status, supported, sensors, error, refresh }
}

export type DepthSensors = ReturnType<typeof useDepthSensors>

const KEY: InjectionKey<DepthSensors> = Symbol('depth-sensors')

export function provideDepthSensors(sensors: DepthSensors): void {
  provide(KEY, sensors)
}

export function injectDepthSensors(): DepthSensors {
  const sensors = inject(KEY)
  if (!sensors) throw new Error('injectDepthSensors needs the sensors provided by App.vue')
  return sensors
}
