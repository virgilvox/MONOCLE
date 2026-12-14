<script setup lang="ts">
/**
 * Before a Ciclop scan: the mode's options and Start; after one, Build. The
 * turntable mode keeps a frame at each stop and carves the shape from the
 * outlines; the laser mode keeps the laser lines and triangulates them.
 */
import { computed } from 'vue'
import CiclopCalibrate from './CiclopCalibrate.vue'
import Icon from '../Icon.vue'
import Segmented from '../Segmented.vue'
import { injectCiclopRun } from '../../composables/useCiclopRun'
import { useScanSession } from '../../composables/useScanSession'
import { roughDuration } from '../../lib/duration'
import { LASER_STEPS, VIEW_CHOICES } from '../../lib/ciclop/sequence'
import { LASER_CHOICES, type LaserChoice } from '../../lib/ciclop/settings'
import { useCaptureStore } from '../../stores/capture'
import { useCiclopStore } from '../../stores/ciclop'

const props = defineProps<{
  mode: 'turntable' | 'depth-anything' | 'photogrammetry' | 'laser'
  cameraActive: boolean
}>()

const capture = useCaptureStore()
const ciclop = useCiclopStore()
const session = useScanSession()
const run = injectCiclopRun()

// Rough seconds per stop, measured on the simulated board's timings: the
// settle waits dominate.
const SECONDS_PER_VIEW = 0.8
const SECONDS_PER_LASER = 0.25
const SECONDS_PER_LASER_STOP = 0.35

const heading = computed(() => {
  if (props.mode === 'laser') return 'Laser scan'
  if (props.mode === 'depth-anything') return 'Depth Anything on the turntable'
  return props.mode === 'photogrammetry' ? 'Photogrammetry on the turntable' : 'Turntable scan'
})
const viewOptions = VIEW_CHOICES.map((views) => ({ value: views, label: `${views} views` }))
const stepOptions = LASER_STEPS.map((step) => ({
  value: step.degrees,
  label: step.label,
  title: `${step.degrees} degrees a step, ${Math.round(360 / step.degrees)} steps`,
}))
const LASER_LABELS: Record<LaserChoice, string> = { both: 'Both', left: 'Left', right: 'Right' }
const laserOptions = LASER_CHOICES.map((choice) => ({ value: choice, label: LASER_LABELS[choice] }))

const estimate = computed(() => {
  if (props.mode !== 'laser') return ciclop.settings.views * SECONDS_PER_VIEW
  const steps = Math.round(360 / ciclop.settings.laserStep)
  const lasers = ciclop.settings.lasers === 'both' ? 2 : 1
  return steps * (SECONDS_PER_LASER_STOP + lasers * SECONDS_PER_LASER)
})

// Only what this mode can build from: a turntable run's frames are no use to
// the laser scan, and the other way round.
const captured = computed(
  () =>
    !capture.scanning &&
    (props.mode === 'laser' ? capture.laserStepCount > 0 : capture.frameCount > 0),
)
const capturedLabel = computed(() =>
  props.mode === 'laser' ? `${capture.laserStepCount} laser steps` : `${capture.frameCount} views`,
)
const blocker = computed(() => {
  if (!ciclop.connected) return 'Connect the scanner above.'
  if (!props.cameraActive) return "Start the scanner's camera above."
  const running = run.running.value
  if (running) {
    return running.startsWith('calibrate')
      ? 'Wait for the calibration to finish.'
      : 'Wait for the scan to finish.'
  }
  return null
})
// A failed scan run says why here, next to Start; a failed calibration says so
// in the calibration panel.
const scanError = computed(() => {
  const kind = run.lastKind.value
  if (run.running.value || !kind || kind.startsWith('calibrate')) return null
  return run.error.value
})
</script>

<template>
  <section class="panel">
    <h2>{{ heading }}</h2>
    <div class="stack">
      <template v-if="mode !== 'laser'">
        <div class="field">
          <span class="small faint">Views in one turn</span>
          <Segmented
            label="Views in one turn"
            :options="viewOptions"
            :model-value="ciclop.settings.views"
            @update:model-value="ciclop.settings.views = $event"
          />
        </div>
        <p class="faint small">
          One frame every {{ Math.round(360 / ciclop.settings.views) }}°,
          {{ roughDuration(estimate) }}. The lasers stay off;
          <template v-if="mode === 'depth-anything'">
            Depth Anything estimates the depth in each photo, so a matte, textured object works
            best.
          </template>
          <template v-else-if="mode === 'photogrammetry'">
            matching detail between the photos places each view, so more views and a textured object
            work best.
          </template>
          <template v-else>the shape is carved from the object's outline in each view.</template>
          First the scan takes the empty platform, then you place the object.
        </p>
      </template>

      <template v-else>
        <div class="field">
          <span class="small faint">Detail</span>
          <Segmented
            label="Laser scan detail"
            :options="stepOptions"
            :model-value="ciclop.settings.laserStep"
            @update:model-value="ciclop.settings.laserStep = $event"
          />
        </div>
        <div class="field">
          <span class="small faint">Lasers</span>
          <Segmented
            label="Lasers"
            :options="laserOptions"
            :model-value="ciclop.settings.lasers"
            @update:model-value="ciclop.settings.lasers = $event"
          />
        </div>
        <p class="faint small">
          {{ Math.round(360 / ciclop.settings.laserStep) }} steps, {{ roughDuration(estimate) }}.
          Dim the room: the camera has to see the red lines.
        </p>
        <CiclopCalibrate :camera-active="cameraActive" />
      </template>

      <template v-if="captured">
        <button class="cta" :disabled="!session.canReconstruct.value" @click="session.reconstruct">
          <Icon name="wireframe" :size="16" />
          Build the 3D model from {{ capturedLabel }}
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
      <p v-if="blocker" class="faint small">{{ blocker }}</p>
      <p v-if="scanError" class="error small" role="alert">The scan stopped: {{ scanError }}</p>
    </div>
  </section>
</template>

<style scoped>
.field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.small {
  font-size: var(--text-xs);
  line-height: 1.4;
}
.quiet {
  align-self: center;
}
</style>
