<script setup lang="ts">
/**
 * The depth camera on the Ciclop's turntable, before a scan: start the depth
 * camera, calibrate the turntable's axis once with a flat board, choose how
 * many stops, and start. After a scan: build the model from the fused
 * surface. Each stop is placed by the motor angle (docs/FUSION-PLAN.md,
 * phase 3); the preview is in the viewport.
 */
import { computed, ref, watch } from 'vue'
import CiclopRunProgress from './CiclopRunProgress.vue'
import Disclosure from '../Disclosure.vue'
import Icon from '../Icon.vue'
import Segmented from '../Segmented.vue'
import { injectCiclopRun } from '../../composables/useCiclopRun'
import { injectDepthSensor } from '../../composables/useDepthSensor'
import { useScanSession } from '../../composables/useScanSession'
import { injectSensorRelay } from '../../composables/useSensorRelay'
import { calibrationFits } from '../../lib/ciclop/depthTurntable'
import { DEPTH_VIEW_CHOICES } from '../../lib/ciclop/sequence'
import { roughDuration } from '../../lib/duration'
import { useCaptureStore } from '../../stores/capture'
import { useCiclopStore } from '../../stores/ciclop'
import { useEngineStore } from '../../stores/engine'

const capture = useCaptureStore()
const ciclop = useCiclopStore()
const engine = useEngineStore()
const session = useScanSession()
const run = injectCiclopRun()
const relay = injectSensorRelay()
// Only to list the sensors plugged in: the stream itself goes through the relay.
const sensors = injectDepthSensor()

// Seconds per stop on the board's timings: the move, the settle wait and
// five frames at 30 a second.
const SECONDS_PER_STOP = 0.8

const chosenUri = ref<string | null>(null)
const canSimulate = import.meta.env.DEV || simulationAllowed()

function simulationAllowed(): boolean {
  try {
    return window.localStorage.getItem('monocle.depth.simulate') === '1'
  } catch {
    return false
  }
}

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
const sensorName = computed(() => relay.meta.value?.name ?? 'Depth camera')
const sensorLine = computed(() => {
  switch (relay.status.value) {
    case 'starting':
      return 'Opening the depth camera'
    case 'stopping':
      return 'Closing the depth camera'
    case 'streaming':
      return sensorName.value
    default:
      if (sensors.status.value === 'checking') return 'Looking for depth cameras'
      if (sensors.sensors.value.length === 0) return 'No depth camera found'
      return sensors.sensors.value.length === 1
        ? sensors.sensors.value[0]!.name
        : `${sensors.sensors.value.length} depth cameras found`
  }
})

function startSensor(simulated = false): void {
  void relay.start(
    simulated
      ? { sensor: 'fake', scene: 'turntable' }
      : { sensor: 'openni2', ...(chosenUri.value ? { uri: chosenUri.value } : {}) },
  )
}

const saved = computed(() => ciclop.settings.depthAxis)
const fits = computed(() => saved.value !== null && calibrationFits(saved.value, relay.meta.value))
const calibrating = computed(() => run.running.value === 'calibrate-depth')
const scanningNow = computed(() => run.running.value === 'depth-turntable')
const calibrationSummary = computed(() => {
  const axis = saved.value
  if (!axis) return 'Not calibrated. A scan needs the turntable axis as the depth camera sees it.'
  const when = new Date(axis.calibratedAt).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  })
  const fit = `fit to ${(axis.rms * 1000).toFixed(1)} mm`
  if (streaming.value && !fits.value) {
    return `Calibrated on ${when} with ${axis.sensor.name} at ${axis.sensor.width}x${axis.sensor.height}, not this camera's image. Calibrate again.`
  }
  return `Calibrated on ${when} with ${axis.sensor.name}, ${fit}.`
})
const calibrationError = computed(() =>
  run.lastKind.value === 'calibrate-depth' && !calibrating.value ? run.error.value : null,
)
const scanError = computed(() =>
  run.lastKind.value === 'depth-turntable' && !scanningNow.value ? run.error.value : null,
)

const viewOptions = DEPTH_VIEW_CHOICES.map((views) => ({
  value: views,
  label: `${views} stops`,
  title: `A stop every ${360 / views} degrees`,
}))
const estimate = computed(() => ciclop.settings.depthViews * SECONDS_PER_STOP)

const busy = computed(() => run.running.value !== null || capture.scanning)
const blocker = computed(() => {
  if (!ciclop.connected) return 'Connect the scanner above.'
  if (!streaming.value) return 'Start the depth camera.'
  if (!fits.value) return 'Calibrate the turntable first.'
  if (run.running.value) return 'Wait for the turntable to finish.'
  return null
})
const calibrateBlocked = computed(() => !ciclop.connected || !streaming.value || busy.value)
const captured = computed(() => !capture.scanning && capture.fusedMeshStaged)
</script>

<template>
  <section class="panel">
    <h2>Depth camera on the turntable</h2>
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
      <button v-else class="quiet" :disabled="busy" @click="relay.stop">
        <Icon name="stop" :size="14" />
        Stop the depth camera
      </button>
      <p v-if="relay.error.value" class="error small" role="alert">{{ relay.error.value }}</p>
      <p class="faint small">
        Stand the depth camera 0.6 to 0.8 m from the platform, looking down at it a little, with the
        whole platform in view.
      </p>
    </div>
  </section>

  <section class="panel">
    <Disclosure title="Calibration" icon="calibrate" :default-open="!fits">
      <p class="small" :class="fits ? 'muted' : 'warn'">{{ calibrationSummary }}</p>
      <p class="faint small">
        Stand a flat board, such as a hardback book, upright near the middle of the platform, facing
        the depth camera. The turntable turns it from one side to the other in nine stops, about
        fifteen seconds. Calibrate again whenever the depth camera is moved.
      </p>
      <CiclopRunProgress v-if="calibrating" />
      <button v-else class="primary" :disabled="calibrateBlocked" @click="run.calibrateDepth">
        <Icon name="calibrate" :size="14" />
        Calibrate
      </button>
      <p v-if="calibrationError" class="error small" role="alert">{{ calibrationError }}</p>
      <button
        v-if="saved && !calibrating"
        class="quiet"
        :disabled="busy"
        @click="ciclop.setDepthAxis(null)"
      >
        Forget this calibration
      </button>
    </Disclosure>
  </section>

  <section class="panel">
    <h2>Scan</h2>
    <div class="stack">
      <div class="field">
        <span class="small faint">Stops in one turn</span>
        <Segmented
          label="Stops in one turn"
          :options="viewOptions"
          :model-value="ciclop.settings.depthViews"
          :disabled="busy"
          @update:model-value="ciclop.settings.depthViews = $event"
        />
      </div>
      <p class="faint small">
        A stop every {{ 360 / ciclop.settings.depthViews }}°, {{ roughDuration(estimate) }}. Only
        what stands over the platform is kept, so the room behind needs no clearing.
      </p>

      <template v-if="captured">
        <button class="cta" :disabled="!session.canReconstruct.value" @click="session.reconstruct">
          <Icon name="wireframe" :size="16" />
          Build the 3D model
        </button>
        <button class="quiet" :disabled="blocker !== null" @click="session.toggleScan">
          <Icon name="play" :size="14" />
          Scan again
        </button>
      </template>
      <button v-else class="cta" :disabled="blocker !== null" @click="session.toggleScan">
        <Icon name="play" :size="16" />
        Start scan
      </button>
      <p v-if="blocker && !busy" class="faint small">{{ blocker }}</p>
      <p v-if="scanError" class="error small" role="alert">The scan stopped: {{ scanError }}</p>
    </div>
  </section>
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
.warn {
  color: var(--warn);
}
.error {
  color: var(--danger);
}
.quiet {
  align-self: center;
}
</style>
