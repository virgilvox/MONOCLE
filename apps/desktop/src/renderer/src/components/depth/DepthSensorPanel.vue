<script setup lang="ts">
/**
 * A depth sensor plugged in: find it, start its preview, frame the object
 * with the distances it reads, and start a scan. During the scan each kept
 * color frame gets the sensor's depth beside it (useScanSession).
 */
import { computed, ref, watch } from 'vue'
import Icon from '../Icon.vue'
import { injectDepthSensor } from '../../composables/useDepthSensor'
import { useScanSession } from '../../composables/useScanSession'
import { useCaptureStore } from '../../stores/capture'
import { decodeDepth, metres, paintDepth, rangeAdvice } from '../../lib/depthPreview'
import { useEngineStore } from '../../stores/engine'

const props = defineProps<{ cameraActive: boolean }>()
const depth = injectDepthSensor()
const session = useScanSession()
const capture = useCaptureStore()
const captured = computed(() => capture.frameCount > 0)
const engine = useEngineStore()
const engineReady = computed(() => engine.status === 'ready')
const canvas = ref<HTMLCanvasElement | null>(null)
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
  engineReady,
  (ready) => {
    if (ready) void depth.refresh()
  },
  { immediate: true },
)

watch(
  depth.sensors,
  (sensors) => {
    if (!sensors.some((sensor) => sensor.uri === chosenUri.value)) {
      chosenUri.value = depth.uri.value ?? sensors[0]?.uri ?? null
    }
  },
  { immediate: true },
)

// The canvas is new each time the panel mounts; paint the last frame into it.
watch(canvas, () => paint(depth.frame.value))

const running = computed(
  () => depth.status.value === 'starting' || depth.status.value === 'streaming',
)
const statusText = computed(() => {
  const status = depth.status.value
  if (!engineReady.value && !running.value) return 'Waiting for the engine to start'
  if (status === 'checking') return 'Looking for sensors'
  if (status === 'starting') return 'Starting the sensor'
  if (status === 'streaming') {
    const name = depth.meta.value?.name ?? 'Depth sensor'
    return depth.source.value === 'fake' ? `${name} (simulated)` : name
  }
  if (depth.supported.value === false) return 'Not available in this build'
  if (depth.sensors.value.length === 0) return 'No sensor found'
  const count = depth.sensors.value.length
  return count === 1 ? depth.sensors.value[0]!.name : `${count} sensors found`
})
const readout = computed(() => {
  const frame = depth.frame.value
  if (!frame || frame.nearMm === null || frame.medianMm === null) return null
  const share = Math.round(frame.validShare * 100)
  return `Nearest ${metres(frame.nearMm)}, middle ${metres(frame.medianMm)}, ${share}% of the view read`
})
const advice = computed(() => (depth.frame.value ? rangeAdvice(depth.frame.value) : null))

watch(depth.frame, (frame) => paint(frame))

function paint(frame: typeof depth.frame.value): void {
  const el = canvas.value
  if (!frame || !el) return
  el.width = frame.width
  el.height = frame.height
  const ctx = el.getContext('2d')
  if (!ctx) return
  const image = ctx.createImageData(frame.width, frame.height)
  paintDepth(decodeDepth(frame), image.data)
  ctx.putImageData(image, 0, 0)
}

function start(): void {
  void depth.start('openni2', chosenUri.value ?? undefined)
}
</script>

<template>
  <section class="panel">
    <h2>Depth camera</h2>
    <div class="stack">
      <div class="status-row">
        <span class="dot" :class="depth.status.value" aria-hidden="true"></span>
        <span class="status-text">{{ statusText }}</span>
        <button
          v-if="!running"
          class="quiet"
          :disabled="!engineReady || depth.status.value === 'checking'"
          title="Look for sensors again"
          @click="depth.refresh"
        >
          <Icon name="reset" :size="14" />
          Look again
        </button>
      </div>

      <label v-if="depth.sensors.value.length > 1 && !running" class="field">
        <span class="small faint">Sensor</span>
        <select v-model="chosenUri">
          <option v-for="sensor in depth.sensors.value" :key="sensor.uri" :value="sensor.uri">
            {{ sensor.name }}
          </option>
        </select>
      </label>

      <div v-if="running" class="preview">
        <canvas ref="canvas" aria-label="Depth preview: brighter is nearer"></canvas>
        <p v-if="depth.status.value === 'starting'" class="preview-note faint small">
          Opening the sensor
        </p>
      </div>
      <p v-if="readout" class="numeric small">{{ readout }}</p>
      <p v-if="advice" class="warn small">{{ advice }}</p>

      <button v-if="running" class="quiet" @click="depth.stop">
        <Icon name="stop" :size="14" />
        Stop preview
      </button>
      <button
        v-else
        class="primary"
        :disabled="depth.sensors.value.length === 0 || depth.status.value === 'checking'"
        @click="start"
      >
        <Icon name="play" :size="14" />
        Start preview
      </button>

      <p v-if="depth.error.value" class="error small" role="alert">{{ depth.error.value }}</p>
      <p v-else-if="depth.supported.value === false" class="faint small">
        Live depth needs the OpenNI2 runtime, which this copy of MONOCLE was built without. Run
        sidecar/native/openni2/build.sh, then restart.
      </p>
      <p v-else-if="!running && depth.sensors.value.length === 0" class="faint small">
        Plug the sensor in by USB, give it a few seconds, then look again. Its color camera is a
        separate device: pick it under Camera.
      </p>
      <p v-else-if="!props.cameraActive" class="faint small">
        Start the sensor's color camera under Camera to scan. It is listed as its own device.
      </p>

      <template v-if="captured">
        <button class="cta" :disabled="!session.canReconstruct.value" @click="session.reconstruct">
          <Icon name="wireframe" :size="16" />
          Build the 3D model from {{ capture.frameCount }} frames
        </button>
        <button class="quiet" :disabled="!props.cameraActive" @click="session.toggleScan">
          <Icon name="play" :size="14" />
          Scan again
        </button>
      </template>
      <button
        v-else
        class="cta"
        :disabled="!props.cameraActive || depth.supported.value === false || !engineReady"
        @click="session.toggleScan"
      >
        <Icon name="play" :size="16" />
        Start scan
      </button>
      <p v-if="captured && depth.framesWithoutDepth.value > 0" class="warn small">
        {{ depth.framesWithoutDepth.value }} of {{ capture.frameCount }} frames got no depth. Those
        are left out of the model.
      </p>

      <button
        v-if="canSimulate && !running"
        class="quiet"
        :disabled="depth.status.value === 'checking'"
        @click="depth.start('fake')"
      >
        Simulate a sensor
      </button>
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
  color: var(--ink);
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ink-lo);
}
.dot.checking,
.dot.starting {
  background: var(--warn);
}
.dot.streaming {
  background: var(--ok);
}
.field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.preview {
  position: relative;
  border-radius: var(--r-md);
  overflow: hidden;
  background: var(--surface-1);
  aspect-ratio: 4 / 3;
}
.preview canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.preview-note {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  margin: 0;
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
</style>
