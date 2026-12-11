<script setup lang="ts">
/**
 * Live depth preview.
 *
 * Renders the camera feed as a displaced point cloud driven by the depth model.
 * The scene itself (lib/viewer/depthScene) builds a static grid of points once;
 * per frame it only updates two textures (depth and color) and their
 * needsUpdate flags. A vertex shader reads the depth texture to push each point
 * along Z, and the fragment shader paints it with the camera color at the same
 * uv. This component runs the depth model, shows its status, and tells the
 * scene when it is shown and when the depth size changes.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useLiveDepth, type DepthQuality } from '@renderer/composables/useLiveDepth'
import {
  DEFAULT_LIVE_DEPTH_MODEL,
  LIVE_DEPTH_MODELS,
  type LiveDepthModel,
} from '@renderer/lib/liveDepthModel'
import { inferenceReadout } from '../lib/inferenceStats'
import { DepthScene } from '../lib/viewer/depthScene'

const props = defineProps<{
  stream: MediaStream | null
  active: boolean
  quality: DepthQuality
}>()

const container = ref<HTMLDivElement | null>(null)

// Which single-image depth model drives the preview. Local to the live view:
// DA2 (default, fp16 on WebGPU) or DA3 (fp32, opt-in). Switching rebuilds the
// worker session, so it is a deliberate toggle rather than a per-frame setting.
const depthModel = ref<LiveDepthModel>(DEFAULT_LIVE_DEPTH_MODEL)

const {
  status,
  backend,
  inferMs,
  errorMessage,
  revision,
  depthData,
  depthSize,
  colorData,
  colorSize,
} = useLiveDepth({
  stream: () => props.stream,
  active: () => props.active,
  quality: () => props.quality,
  model: () => depthModel.value,
})

const overlay = computed(() => {
  if (status.value === 'missing-model') return errorMessage.value
  if (status.value === 'error') return errorMessage.value ?? 'Live depth failed to start'
  if (status.value === 'loading') return 'Loading depth model…'
  return null
})

// Which runtime is really doing the work and how long each frame takes, so the
// user can see whether their GPU is in use.
const readout = computed(() =>
  status.value === 'running' ? inferenceReadout(backend.value, inferMs.value) : null,
)

let viewer: DepthScene | null = null

onMounted(() => {
  const el = container.value
  if (!el) return
  viewer = new DepthScene(el, {
    active: () => props.active,
    revision: () => revision.value,
    depthData: () => depthData.value,
    depthSize: () => depthSize.value,
    colorData,
    colorSize,
  })
  viewer.ensureRenderLoop()
})

onBeforeUnmount(() => {
  viewer?.dispose()
  viewer = null
})

// Only render while the Live tab is showing: the component stays mounted under
// v-show, so an ungated loop would drive the GPU continuously in the background.
watch(
  () => props.active,
  () => viewer?.ensureRenderLoop(),
)

// The depth texture is sized to the model output, which changes with quality.
watch(depthSize, () => viewer?.rebuildDepthTexture())
</script>

<template>
  <div ref="container" class="live-depth">
    <div class="vignette" aria-hidden="true"></div>
    <div class="brackets" aria-hidden="true">
      <span class="corner tl"></span>
      <span class="corner tr"></span>
      <span class="corner bl"></span>
      <span class="corner br"></span>
    </div>
    <div class="model-picker" role="radiogroup" aria-label="Live depth model">
      <button
        v-for="model in LIVE_DEPTH_MODELS"
        :key="model.id"
        type="button"
        role="radio"
        :aria-checked="depthModel === model.id"
        :class="{ active: depthModel === model.id }"
        @click="depthModel = model.id"
      >
        {{ model.label }}
      </button>
    </div>
    <div v-if="overlay" class="live-depth__overlay">{{ overlay }}</div>
    <div v-else-if="readout" class="live-depth__stats mono">{{ readout }}</div>
  </div>
</template>

<style scoped>
.live-depth {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border: var(--stroke-1) solid var(--line);
  border-radius: var(--r-lg);
  background: var(--viewport);
}

.vignette {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: radial-gradient(
    120% 120% at 50% 50%,
    transparent 58%,
    color-mix(in srgb, var(--viewport) 72%, transparent) 100%
  );
}

.brackets {
  position: absolute;
  inset: var(--space-3);
  pointer-events: none;
}
.corner {
  position: absolute;
  width: 20px;
  height: 20px;
  border: var(--stroke-2) solid color-mix(in srgb, var(--accent) 55%, transparent);
}
.corner.tl {
  top: 0;
  left: 0;
  border-right: none;
  border-bottom: none;
}
.corner.tr {
  top: 0;
  right: 0;
  border-left: none;
  border-bottom: none;
}
.corner.bl {
  bottom: 0;
  left: 0;
  border-right: none;
  border-top: none;
}
.corner.br {
  bottom: 0;
  right: 0;
  border-left: none;
  border-top: none;
}

/* Above the error overlay: after a model fails to load, the picker is the
   way back to one that works. */
.model-picker {
  position: absolute;
  z-index: 2;
  top: var(--space-3);
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  gap: var(--stroke-1);
  padding: var(--stroke-1);
  border: var(--stroke-1) solid var(--line);
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--surface-0) 72%, transparent);
  backdrop-filter: blur(6px);
}
.model-picker button {
  padding: var(--space-1) var(--space-3);
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--ink-lo);
  font-size: var(--text-xs);
  cursor: pointer;
}
.model-picker button:hover {
  color: var(--ink);
}
.model-picker button.active {
  color: var(--ink);
  background: color-mix(in srgb, var(--accent) 22%, transparent);
}

.live-depth__stats {
  position: absolute;
  left: var(--space-4);
  bottom: var(--space-3);
  color: var(--ink-lo);
  font-size: var(--text-xs);
  pointer-events: none;
}

.live-depth__overlay {
  position: absolute;
  z-index: 1;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
  text-align: center;
  color: var(--ink);
  background: color-mix(in srgb, var(--surface-0) 72%, transparent);
  font-size: var(--text-sm);
}
</style>
