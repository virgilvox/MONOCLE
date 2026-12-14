<script setup lang="ts">
/**
 * The Scan step. Before a scan: the camera, what moves, and Start (or import
 * a recording instead). During a scan: only what the current phase needs,
 * one main action at a time. After a scan: reconstruct what was captured.
 */
import { computed } from 'vue'
import CiclopBoard from './ciclop/CiclopBoard.vue'
import CiclopDepth from './ciclop/CiclopDepth.vue'
import CiclopRunProgress from './ciclop/CiclopRunProgress.vue'
import CameraRotation from './CameraRotation.vue'
import CiclopScan from './ciclop/CiclopScan.vue'
import DepthHandheldPanel from './depth/DepthHandheldPanel.vue'
import HandheldScanProgress from './depth/HandheldScanProgress.vue'
import DeviceSelect from './DeviceSelect.vue'
import Icon from './Icon.vue'
import ImportMedia from './ImportMedia.vue'
import MethodLine from './MethodLine.vue'
import MotionChoice from './MotionChoice.vue'
import ScanPhases from './ScanPhases.vue'
import type { useCamera } from '../composables/useCamera'
import { injectHandheldScan } from '../composables/useHandheldScan'
import { useScanSession } from '../composables/useScanSession'
import { useCaptureStore } from '../stores/capture'
import { useEngineStore } from '../stores/engine'
import { useSetupStore } from '../stores/setup'

const props = defineProps<{
  camera: ReturnType<typeof useCamera>
  canLive: boolean
  liveEnabled: boolean
  /** Why the live preview stopped mid-scan, if it did. */
  liveError?: string | null
}>()
const emit = defineEmits<{ 'update:liveEnabled': [value: boolean] }>()

const capture = useCaptureStore()
const engine = useEngineStore()
const session = useScanSession()
const setup = useSetupStore()
const handheld = injectHandheldScan()
const ciclopMode = computed(() => setup.activeCiclopMode)
// A recorded depth capture needs no camera and no scan: only the import.
const depthImport = computed(() => setup.method === 'depth-import')

const cameraActive = computed(() => props.camera.active.value)
const turning = computed(
  () => capture.captureStrategy === 'multi-view' && capture.sessionMotion === 'object',
)
const capturing = computed(
  () => capture.scanning && !capture.needsEmptyScene && !capture.needsPlacement,
)
const enough = computed(
  () => capture.targetFrames > 0 && capture.frameCount >= capture.targetFrames,
)
const captured = computed(() => !capture.scanning && capture.frameCount > 0)
// A hand-held depth scan keeps what it fused when finished, so Finish is the
// main action once anything is fused; it waits while the scan starts, saves
// or is rebuilt.
const handheldBusy = computed(
  () =>
    setup.liveDepthCamera &&
    (handheld.phase.value === 'starting' ||
      handheld.phase.value === 'saving' ||
      handheld.phase.value === 'refining'),
)
const finishReady = computed(() =>
  setup.liveDepthCamera ? (handheld.status.value?.fused ?? 0) > 0 : enough.value,
)
const finishLabel = computed(() =>
  setup.liveDepthCamera || capture.hasCapture ? 'Finish scan' : 'Stop scan',
)
const scanTitle = computed(() => {
  if (ciclopMode.value === 'laser') return 'Laser scan'
  if (ciclopMode.value === 'depth') return 'Turntable scan with the depth camera'
  if (ciclopMode.value === 'photogrammetry') return 'Photogrammetry on the turntable'
  if (ciclopMode.value === 'depth-anything') return 'Depth Anything on the turntable'
  if (setup.liveDepthCamera) return 'Scanning with the depth camera'
  return turning.value ? 'Turning the object' : 'Moving the camera'
})
</script>

<template>
  <div class="capture stack">
    <!-- Before a scan -->
    <template v-if="!capture.scanning">
      <MethodLine />
      <DeviceSelect
        v-if="!depthImport && ciclopMode !== 'depth' && !setup.liveDepthCamera"
        :devices="camera.devices.value"
        :active-device-id="camera.activeDeviceId.value"
        :active="cameraActive"
        :error="camera.error.value"
        @start="session.startCamera"
        @stop="camera.stop"
        @change="session.startCamera"
      />
      <CameraRotation
        v-if="setup.scanner === 'webcam'"
        :model-value="capture.cameraRotation"
        @update:model-value="capture.cameraRotation = $event"
      />

      <template v-if="ciclopMode">
        <CiclopBoard />
        <CiclopDepth v-if="ciclopMode === 'depth'" />
        <CiclopScan v-else :mode="ciclopMode" :camera-active="cameraActive" />
      </template>

      <DepthHandheldPanel v-else-if="setup.liveDepthCamera" />

      <section v-else-if="!depthImport" class="panel">
        <h2>What moves</h2>
        <div class="stack">
          <MotionChoice
            v-if="capture.usesMotion"
            :motion="capture.effectiveMotion"
            :locked="false"
            @update:motion="capture.setMotion"
          />
          <label v-if="canLive" class="toggle" title="Builds the mesh while you scan">
            <input
              type="checkbox"
              :checked="liveEnabled"
              @change="emit('update:liveEnabled', ($event.target as HTMLInputElement).checked)"
            />
            <span>Show the mesh forming while I scan</span>
          </label>

          <template v-if="captured">
            <button
              class="cta"
              :disabled="!session.canReconstruct.value"
              @click="session.reconstruct"
            >
              <Icon name="wireframe" :size="16" />
              Build the 3D model from {{ capture.frameCount }} frames
            </button>
            <button class="quiet" :disabled="!cameraActive" @click="session.toggleScan">
              <Icon name="play" :size="14" />
              Scan again
            </button>
          </template>
          <button v-else class="cta" :disabled="!cameraActive" @click="session.toggleScan">
            <Icon name="play" :size="16" />
            Start scan
          </button>
          <p v-if="!cameraActive" class="faint hint">Start the camera above to scan.</p>
        </div>
      </section>

      <ImportMedia
        v-if="!ciclopMode && !setup.liveDepthCamera"
        :importing="capture.importing"
        :reconstructing="capture.reconstructing"
        :ready="engine.status === 'ready'"
        :recording-only="depthImport"
        @import="session.importMedia"
        @cancel="session.cancelReconstruct"
      />
    </template>

    <!-- During a scan -->
    <section v-else class="panel">
      <h2>{{ scanTitle }}</h2>
      <div class="stack">
        <!-- The camera control is hidden during a scan, so its error shows here. -->
        <p v-if="!cameraActive && camera.error.value" class="error small" role="alert">
          {{ camera.error.value }} Finish the scan to keep the frames taken so far.
        </p>
        <ScanPhases
          v-if="turning && ciclopMode !== 'laser' && ciclopMode !== 'depth'"
          :on-turntable="
            ciclopMode === 'turntable' ||
            ciclopMode === 'photogrammetry' ||
            ciclopMode === 'depth-anything'
          "
          :phase="capture.needsEmptyScene ? 'empty' : capture.needsPlacement ? 'place' : 'turn'"
        />

        <template v-if="capture.needsEmptyScene">
          <button
            class="cta"
            :disabled="session.capturingEmptyScene.value"
            @click="session.captureEmptyScene"
          >
            <Icon name="empty-scene" :size="16" />
            {{
              session.capturingEmptyScene.value
                ? 'Capturing the empty scene'
                : 'Capture the empty scene'
            }}
          </button>
          <p class="faint hint">
            {{
              ciclopMode
                ? 'With the platform clear, the scan learns what the scanner looks like empty and keeps only the object.'
                : 'With the object out of view, the scan learns what the background looks like and keeps only what is new.'
            }}
          </p>
          <button
            class="quiet"
            :disabled="session.capturingEmptyScene.value"
            @click="session.skipEmptyScene"
          >
            <Icon name="skip" :size="14" />
            Skip this step
          </button>
        </template>

        <template v-else-if="capture.needsPlacement">
          <button class="cta" @click="session.objectPlaced">
            <Icon name="play" :size="16" />
            {{ ciclopMode ? 'The object is in place, start' : 'The object is back, start' }}
          </button>
          <p class="faint hint">
            {{
              ciclopMode
                ? 'The turntable starts turning when you press start.'
                : 'Nothing is captured until you press start.'
            }}
          </p>
        </template>

        <CiclopRunProgress v-else-if="capturing && ciclopMode" :stoppable="false" />

        <HandheldScanProgress v-else-if="capturing && setup.liveDepthCamera" />

        <template v-else-if="capturing">
          <div class="count">
            <span class="numeric big">{{ capture.frameCount }}</span>
            <span class="faint">
              good frames<template
                v-if="capture.targetFrames > 0 && capture.frameCount < capture.targetFrames"
              >
                of {{ capture.targetFrames }}</template
              ><template v-else-if="capture.targetFrames > 0">, enough to finish</template>
            </span>
          </div>
          <p class="faint hint">Sharp, well-spaced frames are kept on their own.</p>
          <p v-if="props.liveError" class="warn small" role="status">
            The live preview stopped ({{ props.liveError }}). The scan keeps going; build the model
            when you finish.
          </p>
          <button class="quiet" @click="session.captureFrame">
            <Icon name="focus-box" :size="14" />
            Keep this frame too
          </button>
        </template>

        <button
          :class="finishReady ? 'cta' : 'stop'"
          :disabled="handheldBusy"
          @click="session.toggleScan"
        >
          <Icon name="stop" :size="14" />
          {{ finishLabel }}
        </button>
        <button
          v-if="!setup.liveDepthCamera && !ciclopMode"
          class="quiet"
          @click="session.discardScan"
        >
          <Icon name="cancel" :size="14" />
          Discard and start over
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.capture {
  gap: var(--space-3);
}
.toggle {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-xs);
  color: var(--ink);
}
.toggle input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
}
.hint {
  font-size: var(--text-xs);
}
.count {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
}
.big {
  font-size: var(--text-3xl);
  font-weight: var(--weight-bold);
  color: var(--ink-hi);
}
.stop {
  width: 100%;
  padding: var(--space-3);
}
.quiet {
  align-self: center;
}
</style>
