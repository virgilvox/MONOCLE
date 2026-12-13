<script setup lang="ts">
/**
 * Start and stop the depth camera through the sensor relay: which sensor,
 * whether it is streaming, and why it would not start. The frames go to the
 * fusion worker, which shows them in the viewport. Shared by the scans that
 * fuse in the app (the turntable and the hand-held scan); the slot holds
 * where to stand the camera for each.
 */
import { computed, ref, watch } from 'vue'
import Icon from '../Icon.vue'
import { injectDepthSensors } from '../../composables/useDepthSensors'
import { injectSensorRelay } from '../../composables/useSensorRelay'
import { useEngineStore } from '../../stores/engine'
import type { SimulatedScene } from '../../../../shared/sensorRelay'

const props = defineProps<{
  /** A scan is running: the camera must keep streaming. */
  locked: boolean
  /** What a simulated sensor shows, where simulation is allowed. */
  simulatedScene?: SimulatedScene
}>()

const relay = injectSensorRelay()
// Only to list the sensors plugged in: the stream itself goes through the relay.
const sensors = injectDepthSensors()
const engine = useEngineStore()

const chosenUri = ref<string | null>(null)
// A simulated sensor, to try the flow without hardware: development builds,
// or anywhere with localStorage['monocle.depth.simulate'] set to '1'.
const canSimulate = import.meta.env.DEV || simulationAllowed()

function simulationAllowed(): boolean {
  try {
    return window.localStorage.getItem('monocle.depth.simulate') === '1'
  } catch {
    return false
  }
}

// The sensors are listed by the engine, so look once it is up (and again
// after it restarts).
watch(
  () => engine.status === 'ready',
  (ready) => {
    if (ready) void sensors.refresh()
  },
  { immediate: true },
)
watch(
  sensors.sensors,
  (found) => {
    if (!found.some((sensor) => sensor.uri === chosenUri.value)) {
      chosenUri.value = found[0]?.uri ?? null
    }
  },
  { immediate: true },
)

const streaming = computed(() => relay.status.value === 'streaming')
const relayBusy = computed(
  () => relay.status.value === 'starting' || relay.status.value === 'stopping',
)
const sensorLine = computed(() => {
  switch (relay.status.value) {
    case 'starting':
      return 'Opening the depth camera'
    case 'stopping':
      return 'Closing the depth camera'
    case 'streaming':
      return relay.meta.value?.name ?? 'Depth camera'
    default:
      if (sensors.status.value === 'checking') return 'Looking for depth cameras'
      if (sensors.supported.value === false) return 'Not available in this build'
      if (sensors.sensors.value.length === 0) return 'No depth camera found'
      return sensors.sensors.value.length === 1
        ? sensors.sensors.value[0]!.name
        : `${sensors.sensors.value.length} depth cameras found`
  }
})

function startSensor(simulated = false): void {
  void relay.start(
    simulated
      ? { sensor: 'fake', ...(props.simulatedScene ? { scene: props.simulatedScene } : {}) }
      : { sensor: 'openni2', ...(chosenUri.value ? { uri: chosenUri.value } : {}) },
  )
}
</script>

<template>
  <div class="stack">
    <div class="status-row">
      <span class="dot" :class="relay.status.value" aria-hidden="true"></span>
      <span class="status-text">{{ sensorLine }}</span>
    </div>
    <label v-if="sensors.sensors.value.length > 1 && !streaming" class="field">
      <span class="small faint">Sensor</span>
      <select v-model="chosenUri" :disabled="relayBusy">
        <option v-for="sensor in sensors.sensors.value" :key="sensor.uri" :value="sensor.uri">
          {{ sensor.name }}
        </option>
      </select>
    </label>
    <template v-if="!streaming">
      <button
        class="primary"
        :disabled="relayBusy || engine.status !== 'ready' || sensors.sensors.value.length === 0"
        @click="startSensor(false)"
      >
        <Icon name="play" :size="14" />
        Start the depth camera
      </button>
      <button v-if="canSimulate" class="quiet" :disabled="relayBusy" @click="startSensor(true)">
        Use a simulated depth camera
      </button>
      <button
        v-if="sensors.sensors.value.length === 0"
        class="quiet"
        :disabled="engine.status !== 'ready' || sensors.status.value === 'checking'"
        @click="sensors.refresh"
      >
        <Icon name="reset" :size="14" />
        Look again
      </button>
    </template>
    <button v-else class="quiet" :disabled="locked" @click="relay.stop">
      <Icon name="stop" :size="14" />
      Stop the depth camera
    </button>
    <p v-if="relay.error.value" class="error small" role="alert">{{ relay.error.value }}</p>
    <p v-else-if="sensors.supported.value === false" class="faint small">
      Live depth cameras work in the Mac app for Apple Silicon for now. On this computer, import a
      recording from the depth camera instead (Stray Scanner, TUM or ETH3D).
    </p>
    <p v-else-if="!streaming && sensors.sensors.value.length === 0" class="faint small">
      Plug the depth camera in by USB, give it a few seconds, then look again.
    </p>
    <slot />
  </div>
</template>

<style scoped>
.status-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.status-text {
  flex: 1;
  font-size: var(--text-sm);
  color: var(--ink-hi);
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: var(--r-full);
  background: var(--line-strong);
}
.dot.streaming {
  background: var(--ok);
}
.dot.starting,
.dot.stopping {
  background: var(--warn);
}
.field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.small {
  font-size: var(--text-xs);
  line-height: 1.4;
}
.error {
  color: var(--danger);
}
.quiet {
  align-self: center;
}
</style>
