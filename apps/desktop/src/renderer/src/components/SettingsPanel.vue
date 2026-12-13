<script setup lang="ts">
/**
 * Everything a scan can be tuned with, kept out of the scan's path: the
 * preset, model and quality overrides, where camera positions may come from,
 * what this machine can run, and the engine's diagnostics. Opened from the header; Done returns to the step.
 */
import { computed } from 'vue'
import AdvancedControls from './AdvancedControls.vue'
import CapabilityList from './CapabilityList.vue'
import Disclosure from './Disclosure.vue'
import EngineStatus from './EngineStatus.vue'
import Icon from './Icon.vue'
import MachineAdvisor from './MachineAdvisor.vue'
import MethodLine from './MethodLine.vue'
import PhotogrammetrySettings from './PhotogrammetrySettings.vue'
import ScanPresetPicker from './ScanPresetPicker.vue'
import TrackingSettings from './TrackingSettings.vue'
import type { GpuCapabilities } from '../composables/useGpu'
import { useScanSession } from '../composables/useScanSession'
import type { MachineProfile } from '../lib/capability'
import { PHOTOGRAMMETRY_BACKEND } from '../lib/reconstructRequest'
import { CICLOP_LASER_BACKEND, useCaptureStore } from '../stores/capture'
import { SYNTHETIC_BACKEND } from '../lib/reconstructRequest'
import { useEngineStore } from '../stores/engine'

defineProps<{ profile: MachineProfile; capabilities: GpuCapabilities }>()
const emit = defineEmits<{ close: [] }>()

const capture = useCaptureStore()
const engine = useEngineStore()
const session = useScanSession()

// The laser scan needs a Ciclop's laser data, so it is a model to pick only
// while it is the one in use; the Ciclop method chooses it.
const usesPhotogrammetry = computed(() => capture.effectiveBackend === PHOTOGRAMMETRY_BACKEND)

// The depth model list holds depth models. The synthetic test has its own
// button under Diagnostics; photogrammetry and the laser come with their
// methods. Each still shows while it is the one in use.
const NOT_DEPTH_MODELS = new Set([CICLOP_LASER_BACKEND, PHOTOGRAMMETRY_BACKEND, SYNTHETIC_BACKEND])
const pickableBackends = computed(() =>
  engine.backends.filter((b) => !NOT_DEPTH_MODELS.has(b.id) || b.id === capture.effectiveBackend),
)
</script>

<template>
  <div class="settings stack" aria-label="Settings">
    <div class="head">
      <h2 class="title">Settings</h2>
      <button class="primary" @click="emit('close')">
        <Icon name="check" :size="14" />
        Done
      </button>
    </div>
    <p v-if="capture.scanning" class="faint hint">
      A scan is running. Settings apply to the next one.
    </p>
    <MethodLine />
    <ScanPresetPicker
      :selected="capture.presetId"
      :color="capture.color"
      :output="capture.effectiveOutput"
      :supports-rich-output="capture.supportsRichOutput"
      :checkpoint="capture.effectiveCheckpoint"
      :splat="capture.splat"
      :locked="capture.scanning"
      @color-override="capture.setColorOverride"
      @output="capture.setOutput"
      @splat="capture.setSplat"
    />
    <Disclosure v-if="usesPhotogrammetry" title="Photogrammetry" icon="lens">
      <PhotogrammetrySettings
        :options="capture.photogrammetry"
        :locked="capture.scanning"
        @change="capture.setPhotogrammetry"
      />
    </Disclosure>
    <AdvancedControls
      :backends="pickableBackends"
      :effective-backend="capture.effectiveBackend"
      :default-backend="capture.defaultBackend"
      :preset-quality="capture.activePreset.quality"
      :quality="capture.quality"
      :checkpoint="capture.effectiveCheckpoint"
      :uses-checkpoint="capture.usesCheckpoint"
      :device="capture.device"
      :profile="profile"
      :has-overrides="capture.hasOverrides"
      :locked="capture.scanning"
      @backend-override="capture.setBackendOverride"
      @quality-override="capture.setQualityOverride"
      @checkpoint-override="capture.setCheckpointOverride"
      @device="capture.setDevice"
      @reset-overrides="capture.resetOverrides"
      @run-synthetic="session.runSynthetic"
    />
    <Disclosure title="Camera tracking" icon="measure">
      <TrackingSettings
        :markerless="capture.markerless"
        :refine-poses="capture.refinePoses"
        :locked="capture.scanning"
        @markerless="capture.setMarkerless"
        @refine-poses="capture.setRefinePoses"
      />
    </Disclosure>
    <Disclosure title="This machine" icon="engine">
      <MachineAdvisor :profile="profile" :effective-backend="capture.effectiveBackend" />
    </Disclosure>
    <Disclosure title="Diagnostics" icon="diagnostics">
      <CapabilityList :capabilities="capabilities" />
      <EngineStatus
        :status="engine.status"
        :logs="engine.logs"
        @start="engine.start"
        @stop="engine.stop"
      />
    </Disclosure>
  </div>
</template>

<style scoped>
.settings {
  gap: var(--space-3);
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.title {
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: var(--weight-semibold);
  color: var(--ink-hi);
}
.hint {
  font-size: var(--text-xs);
}
</style>
