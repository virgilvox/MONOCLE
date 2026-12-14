<script setup lang="ts">
/**
 * The app shell: header, the viewport, and the side panel showing the current
 * step (Scan or Result) or Settings. The scan's order of operations lives in
 * composables/useScanSession, the panels read the stores themselves, and this
 * file only wires the pieces together.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppHeader from './components/AppHeader.vue'
import CapturePanel from './components/CapturePanel.vue'
import EngineAlert from './components/EngineAlert.vue'
import ResultPanel from './components/ResultPanel.vue'
import SettingsPanel from './components/SettingsPanel.vue'
import SetupPanel from './components/SetupPanel.vue'
import StageView from './components/StageView.vue'
import StatusBar from './components/StatusBar.vue'
import UpdateBanner from './components/UpdateBanner.vue'
import WorkflowStepper from './components/WorkflowStepper.vue'
import { useCamera } from './composables/useCamera'
import { provideCiclopRun, useCiclopRun } from './composables/useCiclopRun'
import { provideDepthSensors, useDepthSensors } from './composables/useDepthSensors'
import { useEngineHealth } from './composables/useEngineHealth'
import { provideHandheldScan, useHandheldScan } from './composables/useHandheldScan'
import { useLiveReconstruction } from './composables/useLiveReconstruction'
import { useMachineProfile } from './composables/useMachineProfile'
import { usePersistedSettings } from './composables/usePersistedSettings'
import { createScanSession, provideScanSession } from './composables/useScanSession'
import { provideSensorRelay, useSensorRelay } from './composables/useSensorRelay'
import { useStageTabs } from './composables/useStageTabs'
import { useWorkflowSteps } from './composables/useWorkflowSteps'
import { objectScanDetail } from './lib/scanEngine'
import { depthColorCamera, scannerCameraSize } from './lib/scannerCamera'
import { useCaptureStore } from './stores/capture'
import { useCiclopStore } from './stores/ciclop'
import { useDa3Store } from './stores/da3'
import { useEngineStore } from './stores/engine'
import { useSetupStore } from './stores/setup'
import type { AppInfo } from '../../shared/ipc'

const camera = useCamera()
const capture = useCaptureStore()
const da3 = useDa3Store()
const engine = useEngineStore()
const appInfo = ref<AppInfo | null>(null)
const stage = ref<InstanceType<typeof StageView> | null>(null)
const settingsOpen = ref(false)

const live = useLiveReconstruction()

const setup = useSetupStore()
const ciclop = useCiclopStore()
const grab = async () => (await stage.value?.grab()) ?? null
// The depth camera through the relay, into the fusion worker: the depth
// camera on the turntable and in the hand fuse there (docs/FUSION-PLAN.md).
const sensorRelay = useSensorRelay()
provideSensorRelay(sensorRelay)
const ciclopRun = useCiclopRun({ grab, relay: sensorRelay })
provideCiclopRun(ciclopRun)
const handheldScan = useHandheldScan(sensorRelay)
provideHandheldScan(handheldScan)
// The depth sensors plugged in, listed by the engine.
provideDepthSensors(useDepthSensors())
/** The depth camera fuses in the app: on the turntable, or held in the hand. */
const depthFusion = computed(() => setup.activeCiclopMode === 'depth' || setup.liveDepthCamera)
const { stageView, stageTabsEl, selectTab, tabDisabled, onTabsKeydown } = useStageTabs(
  live.liveActive,
  () => depthFusion.value,
)

const session = createScanSession({
  camera,
  grab,
  // A depth scan is watched in the Depth tab: the sensor's depth, then the surface.
  showCamera: () => (stageView.value = depthFusion.value ? 'live' : 'camera'),
  liveEnabled: live.liveEnabled,
  canLive: live.canLive,
  startLive: live.startLive,
  stopLive: live.stopLive,
  ciclop: {
    run: ciclopRun,
    mode: () => setup.activeCiclopMode,
  },
  cameraSize: () => scannerCameraSize(setup.scanner, setup.liveDepthCamera),
  preferredCamera: () =>
    setup.liveDepthCamera ? depthColorCamera(camera.devices.value) : undefined,
  handheld: {
    scan: handheldScan,
    // Hand-held tracking is markerless: only with the user's consent.
    active: () => setup.liveDepthCamera && capture.markerless,
    preset: () => capture.handheldPreset,
  },
})
provideScanSession(session)

// A camera already running when the scanner changes keeps its old size, and
// a Ciclop or depth camera then gets frames its geometry does not fit. Start
// it again at the size the new scanner wants.
watch(
  () => scannerCameraSize(setup.scanner, setup.liveDepthCamera),
  (size, was) => {
    if (capture.scanning || !camera.active.value) return
    if (size?.width === was?.width && size?.height === was?.height) return
    void session.startCamera(camera.activeDeviceId.value ?? undefined)
  },
)

// Main asks before quitting, updating or closing the window while this is true.
watch(
  () => capture.hasUnsavedWork,
  (unsaved) => void window.api.setUnsavedWork(unsaved),
  { immediate: true },
)

// Leaving the methods that fuse depth in the app stops the relay's stream.
watch(depthFusion, (fusing) => {
  if (!fusing) void sensorRelay.stop()
})
// The depth camera's colour comes from its own webcam (depthColorCamera),
// started once the depth stream is up; its frames colour the fusion. Any
// other webcam would not line up with the depth, so none is started then.
watch(
  () =>
    [sensorRelay.status.value, depthFusion.value, depthColorCamera(camera.devices.value)] as const,
  ([status, fusing, colourCamera]) => {
    if (status === 'streaming' && fusing && colourCamera && !camera.active.value) {
      void session.startCamera(colourCamera)
    }
  },
)
watch(
  () => [depthFusion.value, camera.stream.value] as const,
  ([fusing, stream]) => sensorRelay.feedColour(fusing ? stream : null),
  { immediate: true },
)

// A Ciclop's camera is mounted on its side (its own setting, which its
// calibration depends on); a webcam can be turned any way round.
const cameraRotation = computed(() =>
  setup.scanner === 'ciclop'
    ? ciclop.settings.rotation
    : setup.scanner === 'webcam'
      ? capture.cameraRotation
      : 0,
)
const { savedCameraDeviceId } = usePersistedSettings({
  liveEnabled: live.liveEnabled,
  cameraDeviceId: camera.activeDeviceId,
})

// Finishing the first-run setup for a webcam starts the camera: it is the
// next thing the user would do.
watch(
  () => setup.setupDone,
  (done, was) => {
    if (done && !was && setup.scanner === 'webcam' && !camera.active.value) {
      void session.startCamera(undefined)
    }
  },
)

// The setup opened from Settings replaces it, as Settings would hide it.
watch(
  () => setup.open,
  (open) => {
    if (open) settingsOpen.value = false
  },
)

const {
  engineLabel,
  engineState,
  restarting: restartingEngine,
  restart: onRestartEngine,
} = useEngineHealth()
const { workflowSteps, shownStep, showStep } = useWorkflowSteps()
const { capabilities, detect, machineProfile } = useMachineProfile()

/** What the object scan runs here, for the preset card. */
const engineDetail = computed(() => {
  const device = machineProfile.value.torchDevice
  const gpu = device === 'mps' || device === 'cuda'
  return objectScanDetail(gpu, da3.installed || device !== 'unknown')
})

// Starting a scan or a reconstruction is the work moving on: show it.
watch(
  () => capture.scanning || capture.reconstructing,
  (busy) => {
    if (busy) settingsOpen.value = false
  },
)

function onTabsKeydown2(event: KeyboardEvent): void {
  stageTabsEl.value = event.currentTarget as HTMLElement
  onTabsKeydown(event)
}

onMounted(async () => {
  appInfo.value = await window.api.getAppInfo()
  engine.bind()
  void engine.start()
  // refresh() catches its own failure and lands it in the pack panel's error
  // line, so the fire-and-forget cannot become an unhandled rejection.
  void da3.refresh()
  await detect()
  await camera.listDevices()
  // After the first run, start the camera the user scanned with last time, if
  // it is still plugged in.
  const last = savedCameraDeviceId
  if (setup.setupDone && last && camera.devices.value.some((d) => d.deviceId === last)) {
    await session.startCamera(last)
  }
})

onBeforeUnmount(() => session.dispose())
</script>

<template>
  <div class="app">
    <AppHeader
      :engine-label="engineLabel"
      :engine-state="engineState"
      :settings-open="settingsOpen"
      @toggle-settings="settingsOpen = !settingsOpen"
    />

    <main class="workspace">
      <StageView
        ref="stage"
        :view="stageView"
        :tab-disabled="tabDisabled"
        :stream="camera.stream.value"
        :camera-active="camera.active.value"
        :rotation="cameraRotation"
        :driven="setup.activeCiclopMode !== null || setup.liveDepthCamera"
        :depth-fusion="depthFusion"
        :scanning="capture.scanning"
        :strategy="capture.captureStrategy"
        :staged="capture.frameCount || capture.laserStepCount"
        :target="capture.targetFrames"
        :reason="session.gateReason.value"
        :motion="capture.sessionMotion"
        :needs-empty-scene="capture.needsEmptyScene"
        :needs-placement="capture.needsPlacement"
        :quality="capture.quality"
        :live-active="live.liveActive.value"
        :live-frame-count="live.liveFrameCount.value"
        :live-mesh-data="live.liveMeshData.value"
        :preview-data="live.previewData.value"
        :preview-format="live.previewFormat.value"
        :preview-has-result="live.previewHasResult.value"
        :preview-output="live.previewOutput.value"
        @select="selectTab"
        @tabs-keydown="onTabsKeydown2"
      />

      <aside class="sidebar">
        <div class="sidebar-head stack">
          <UpdateBanner />
          <EngineAlert
            :status="engine.status"
            :message="engine.lastErrorMessage()"
            :restarting="restartingEngine"
            @restart="onRestartEngine"
          />
          <WorkflowStepper
            v-if="!settingsOpen && !setup.open && workflowSteps.length > 1"
            :steps="workflowSteps"
            :shown="shownStep"
            @show="showStep"
          />
        </div>

        <section v-if="settingsOpen" class="step-panel">
          <SettingsPanel
            :profile="machineProfile"
            :capabilities="capabilities"
            @close="settingsOpen = false"
          />
        </section>
        <section v-else-if="setup.open" class="step-panel">
          <SetupPanel :engine-detail="engineDetail" />
        </section>
        <section v-else-if="shownStep === 'capture'" class="step-panel" aria-label="Scan">
          <CapturePanel
            :camera="camera"
            :can-live="live.canLive.value"
            :live-enabled="live.liveEnabled.value"
            :live-error="live.liveError.value"
            @update:live-enabled="live.liveEnabled.value = $event"
          />
        </section>
        <section v-else class="step-panel" aria-label="Result">
          <ResultPanel />
        </section>
      </aside>
    </main>

    <StatusBar
      :app-info="appInfo"
      :engine-status="engine.status"
      :camera-active="camera.active.value"
    />
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.workspace {
  flex: 1;
  display: grid;
  grid-template-columns: 1fr 380px;
  gap: var(--space-4);
  padding: var(--space-4);
  min-height: 0;
}

.sidebar {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-height: 0;
}

.sidebar-head {
  gap: var(--space-3);
  flex: none;
}

/* One step's controls at a time, sized to fit the window; the panel scrolls
   only on a window too short for them. */
.step-panel {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding-right: var(--space-1);
}
</style>
