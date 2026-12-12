<script setup lang="ts">
/**
 * The depth camera held in the hand, before a scan: start the depth camera,
 * choose what is being scanned (it sizes the volume), and start. The scan
 * follows the camera with markerless tracking, so it waits until the user
 * has turned that on in Settings (docs/FUSION-PLAN.md, section 2). After a
 * scan: build the model from the fused surface. The preview is in the
 * viewport; progress during the scan is HandheldScanProgress.
 */
import type { ScanPreset } from '@monoclejs/fusion'
import { computed } from 'vue'
import DepthCameraControls from './DepthCameraControls.vue'
import Icon from '../Icon.vue'
import Segmented from '../Segmented.vue'
import { injectHandheldScan } from '../../composables/useHandheldScan'
import { useScanSession } from '../../composables/useScanSession'
import { injectSensorRelay } from '../../composables/useSensorRelay'
import { HANDHELD_PRESETS, outcomeLine } from '../../lib/depth/handheldGuidance'
import { useCaptureStore } from '../../stores/capture'

const capture = useCaptureStore()
const session = useScanSession()
const relay = injectSensorRelay()
const handheld = injectHandheldScan()

const presetOptions = HANDHELD_PRESETS.map((choice) => ({
  value: choice.value,
  label: choice.label,
  title: choice.detail,
}))
const presetDetail = computed(
  () => HANDHELD_PRESETS.find((choice) => choice.value === capture.handheldPreset)?.detail ?? '',
)

const captured = computed(() => !capture.scanning && capture.fusedMeshStaged)
const blocker = computed(() => {
  if (!capture.markerless) return null
  if (relay.status.value !== 'streaming') return 'Start the depth camera.'
  return null
})
const summaryLine = computed(() => {
  const summary = handheld.summary.value
  if (!summary || !captured.value) return null
  const seconds = Math.round(summary.seconds)
  return `${summary.fused.toLocaleString()} of ${summary.frames.toLocaleString()} frames fused over ${seconds} s.`
})
const outcome = computed(() => (captured.value ? outcomeLine(handheld.outcome.value) : null))

function choosePreset(preset: ScanPreset): void {
  capture.setHandheldPreset(preset)
}
</script>

<template>
  <section class="panel">
    <h2>Depth camera</h2>
    <DepthCameraControls :locked="capture.scanning">
      <p class="faint small">
        Hold the depth camera at least 0.6 m from what you scan. It reads nothing nearer.
      </p>
    </DepthCameraControls>
  </section>

  <section class="panel">
    <h2>Scan by hand</h2>
    <div class="stack">
      <template v-if="capture.markerless">
        <div class="field">
          <span class="small faint">What you are scanning</span>
          <Segmented
            label="What you are scanning"
            :options="presetOptions"
            :model-value="capture.handheldPreset"
            :disabled="capture.scanning"
            @update:model-value="choosePreset"
          />
        </div>
        <p class="faint small">{{ presetDetail }}</p>

        <template v-if="captured">
          <p v-if="summaryLine" class="small muted">{{ summaryLine }}</p>
          <p v-if="outcome" class="small muted">{{ outcome }}</p>
          <button
            class="cta"
            :disabled="!session.canReconstruct.value"
            @click="session.reconstruct"
          >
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
        <p v-if="blocker" class="faint small">{{ blocker }}</p>
        <p v-if="handheld.error.value" class="error small" role="alert">
          {{ handheld.error.value }}
        </p>
      </template>
      <p v-else class="small">
        A hand-held scan works out where the depth camera is from the depth itself. Turn on
        Markerless tracking (experimental) in Settings to scan this way.
      </p>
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
.error {
  color: var(--danger);
}
.quiet {
  align-self: center;
}
</style>
