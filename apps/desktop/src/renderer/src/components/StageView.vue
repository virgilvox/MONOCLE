<script setup lang="ts">
/**
 * The viewport: the camera while scanning, the depth view on request, and the
 * 3D result. The view follows the workflow on its own (useStageTabs jumps to
 * 3D when a result lands); the small switch in the corner is for looking at
 * something else, not a step the user has to take.
 */
import type { CaptureMotion, ReconstructOutput } from '@monoclejs/protocol'
import { ref } from 'vue'
import CameraView from './CameraView.vue'
import CaptureHud from './CaptureHud.vue'
import DepthFusionPreview from './depth/DepthFusionPreview.vue'
import Icon from './Icon.vue'
import LiveDepthView from './LiveDepthView.vue'
import MeshViewer from './MeshViewer.vue'
import StatusIndicator from './StatusIndicator.vue'
import type { GateReason } from '../composables/useKeyframeGate'
import { STAGE_TABS, type StageView } from '../composables/useStageTabs'
import type { MeshFormat } from '../lib/meshFormat'
import type { Rotation } from '../lib/frameRotation'
import type { CaptureStrategy, Quality } from '../lib/presets'

defineProps<{
  view: StageView
  tabDisabled: (id: StageView) => boolean
  stream: MediaStream | null
  cameraActive: boolean
  /** Clockwise turn of the camera image. */
  rotation?: Rotation
  /** The capture loop's guidance is moot: a scanner drives the capture, or
   * the depth camera fuses in the app. */
  driven?: boolean
  /** The depth camera fuses in the app (on the turntable or in the hand):
   * its view replaces the camera's. */
  depthFusion?: boolean
  scanning: boolean
  strategy: CaptureStrategy
  staged: number
  target: number
  reason: GateReason
  motion: CaptureMotion
  needsEmptyScene: boolean
  needsPlacement: boolean
  quality: Quality
  liveActive: boolean
  liveFrameCount: number
  liveMeshData: Uint8Array | null
  previewData: Uint8Array | null
  previewFormat: MeshFormat
  previewHasResult: boolean
  previewOutput: ReconstructOutput
}>()

/** The Camera tab with a depth camera but no colour camera streaming. */
const NO_COLOUR_CAMERA =
  "The depth camera's own colour camera was not found. Scans will be depth only."
const emit = defineEmits<{ select: [id: StageView]; tabsKeydown: [event: KeyboardEvent] }>()

const cameraView = ref<InstanceType<typeof CameraView> | null>(null)

defineExpose({ grab: async () => (await cameraView.value?.grab()) ?? null })
</script>

<template>
  <div class="stage">
    <div id="stage-panel" class="stage-body" role="tabpanel" :aria-labelledby="`stage-tab-${view}`">
      <div v-show="view === 'camera'" class="layer">
        <CameraView
          ref="cameraView"
          :empty-hint="depthFusion ? NO_COLOUR_CAMERA : undefined"
          :stream="stream"
          :active="cameraActive"
          :scanning="scanning"
          :rotation="rotation ?? 0"
        />
        <CaptureHud
          v-if="!driven"
          :scanning="scanning"
          :strategy="strategy"
          :staged="staged"
          :target="target"
          :reason="reason"
          :motion="motion"
          :needs-empty-scene="needsEmptyScene"
          :needs-placement="needsPlacement"
        />
        <!-- The live mesh sits over the camera so the user can frame the
             object and watch the mesh form at the same time. -->
        <div v-if="liveActive" class="live-inset">
          <div class="live-inset-head">
            <StatusIndicator state="busy" label="Live reconstructing" />
            Live mesh
            <span class="numeric">{{ liveFrameCount }}</span>
            <span class="faint">frames</span>
          </div>
          <MeshViewer
            class="live-inset-view"
            compact
            :data="liveMeshData"
            format="ply"
            :has-result="false"
            output="mesh"
            :keep-view="true"
          />
        </div>
      </div>
      <!-- A depth camera's own depth, then the surface as it fuses; otherwise
           Depth Anything's estimate from the webcam. -->
      <div v-if="depthFusion" v-show="view === 'live'" class="layer">
        <DepthFusionPreview />
      </div>
      <LiveDepthView
        v-else
        v-show="view === 'live'"
        class="layer"
        :stream="stream"
        :active="view === 'live'"
        :quality="quality"
      />
      <MeshViewer
        v-if="view === 'preview'"
        class="layer"
        :data="previewData"
        :format="previewFormat"
        :has-result="previewHasResult"
        :output="previewOutput"
        :keep-view="liveActive"
      />
      <div v-if="liveActive && view === 'preview'" class="live-badge">
        <StatusIndicator state="busy" label="Live reconstructing" />
        Live
        <span class="numeric">{{ liveFrameCount }}</span>
        <span class="faint">frames</span>
      </div>
    </div>

    <div
      class="view-switch"
      role="tablist"
      aria-label="View"
      @keydown="emit('tabsKeydown', $event)"
    >
      <button
        v-for="tab in STAGE_TABS"
        :id="`stage-tab-${tab.id}`"
        :key="tab.id"
        role="tab"
        :aria-selected="view === tab.id"
        aria-controls="stage-panel"
        :tabindex="view === tab.id ? 0 : -1"
        :class="{ active: view === tab.id }"
        :disabled="tabDisabled(tab.id)"
        @click="emit('select', tab.id)"
      >
        <Icon :name="tab.icon" :size="14" />
        {{ tab.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.stage {
  position: relative;
  min-height: 0;
  height: 100%;
}
.stage-body {
  position: relative;
  height: 100%;
}
.stage-body > .layer {
  height: 100%;
}
.layer {
  position: relative;
}

/* The view switch floats in the viewport's top-left corner, out of the way of
   the HUD (bottom) and the live inset (bottom right). */
.view-switch {
  position: absolute;
  top: var(--space-3);
  left: var(--space-3);
  z-index: 3;
  display: flex;
  gap: 2px;
  padding: 3px;
  border-radius: var(--r-md);
  border: var(--stroke-1) solid var(--line);
  background: color-mix(in srgb, var(--surface-0) 80%, transparent);
  backdrop-filter: blur(8px);
}
.view-switch button {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-1) var(--space-3);
  font-size: var(--text-xs);
  color: var(--ink);
  background: transparent;
  border: var(--stroke-1) solid transparent;
  border-radius: var(--r-sm);
}
.view-switch button:hover:not(:disabled) {
  color: var(--ink-hi);
  background: var(--surface-2);
}
.view-switch button.active {
  color: var(--ink-hi);
  background: var(--accent-tint);
  border-color: var(--accent);
}

.live-inset {
  position: absolute;
  right: var(--space-3);
  bottom: var(--space-3);
  width: min(30%, 320px);
  aspect-ratio: 4 / 3;
  display: flex;
  flex-direction: column;
  border: var(--stroke-1) solid var(--accent);
  border-radius: var(--r-md);
  overflow: hidden;
  background: var(--surface-0);
  z-index: 2;
}
.live-inset-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
  font-size: var(--text-xs);
  color: var(--ink-hi);
  border-bottom: var(--stroke-1) solid var(--line);
}
.live-inset-view {
  flex: 1 1 auto;
  min-height: 0;
}

.live-badge {
  position: absolute;
  top: var(--space-3);
  right: var(--space-3);
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
  border-radius: var(--r-full);
  background: color-mix(in srgb, var(--surface-0) 82%, transparent);
  border: var(--stroke-1) solid var(--accent);
  color: var(--ink-hi);
  font-size: var(--text-xs);
  box-shadow: var(--elevation-2);
  pointer-events: none;
}
</style>
