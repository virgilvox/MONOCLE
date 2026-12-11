<script setup lang="ts">
import type { ReconstructOutput } from '@monoclejs/protocol'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import ViewerToolbar from './ViewerToolbar.vue'
import type { MeshFormat } from '../lib/meshFormat'
import { outputPreview } from '../lib/outputPreview'
import { MeshScene, type ViewerBackground, type ViewMode } from '../lib/viewer/meshScene'

const props = defineProps<{
  data: Uint8Array | null
  format: MeshFormat
  /** True when a reconstruction exists even if its bytes could not load. */
  hasResult: boolean
  /** The product this result represents. Non-mesh outputs (Gaussian splat,
   *  COLMAP) are not three.js geometry and get an honest, distinct state. */
  output?: ReconstructOutput
  /** True while showing a live, still-forming mesh. The camera is framed on the
   *  first update and then left alone so the user can orbit while scanning. */
  keepView?: boolean
  /** A small inset over the camera: no toolbar or hints, just the mesh. */
  compact?: boolean
}>()

// What this output actually is: whether the viewer can render it, and the
// honest label/hint to show when it cannot.
const preview = computed(() => outputPreview(props.output))

const container = ref<HTMLDivElement | null>(null)
const mode = ref<ViewMode>('shaded')
const pointSize = ref(3)
const background = ref<ViewerBackground>('dark')
const contextLost = ref(false)
// True when the WebGL context could not be created at all (no GPU, blocklisted
// driver, too many live contexts). Distinct from contextLost, which is a
// recoverable runtime loss; a creation failure has no context to restore.
const webglFailed = ref(false)
// True when bytes are present but the loader could not parse them (corrupt or
// truncated artifact). Drives a distinct "could not load" overlay so the user
// is not left staring at an empty grid with an inviting orbit hint.
const loadFailed = ref(false)

// The three.js scene (lib/viewer/meshScene). Null until mounted, and for good
// when WebGL could not start.
let viewer: MeshScene | null = null

onMounted(() => {
  const el = container.value
  if (!el) return
  try {
    viewer = new MeshScene(el, {
      data: () => props.data,
      format: () => props.format,
      previewable: () => preview.value.previewable,
      keepView: () => Boolean(props.keepView),
      mode: () => mode.value,
      pointSize: () => pointSize.value,
      background: () => background.value,
      onContextLost: (lost) => {
        contextLost.value = lost
      },
      onLoadFailed: (failed) => {
        loadFailed.value = failed
      },
    })
  } catch (error) {
    // WebGLRenderer throws here when the browser cannot grant a context. Show a
    // clear message instead of a blank canvas, and do not start the render loop.
    webglFailed.value = true
    console.error('MeshViewer: WebGL unavailable', error)
    return
  }
  viewer.load()
  viewer.start()
})

onBeforeUnmount(() => {
  viewer?.dispose()
  viewer = null
})

watch([() => props.data, () => props.output], () => viewer?.load())
watch(
  () => props.keepView,
  () => viewer?.forgetLiveFraming(),
)
watch(mode, () => viewer?.applyMode())
watch(pointSize, () => viewer?.applyPointSize())
watch(background, () => viewer?.applyBackground())

function resetView(): void {
  viewer?.resetView()
}
</script>

<template>
  <div class="viewer">
    <ViewerToolbar
      v-show="!compact && data && preview.previewable"
      :mode="mode"
      :point-size="pointSize"
      :background="background"
      @update:mode="mode = $event"
      @update:point-size="pointSize = $event"
      @update:background="background = $event"
      @reset="resetView"
    />
    <div class="stage">
      <div
        ref="container"
        class="canvas-host"
        tabindex="0"
        role="application"
        aria-label="3D reconstruction preview. Drag to orbit, scroll to zoom, arrow keys to pan."
      ></div>
      <div class="vignette" aria-hidden="true"></div>
      <!-- One overlay at a time: context loss takes priority, then a hard WebGL
           failure, then an output that is honestly not a previewable mesh
           (Gaussian splat, COLMAP), then a parse/load failure, then the empty
           states. -->
      <div v-if="contextLost" class="overlay">
        <Icon name="lens" :size="26" class="overlay-glyph" />
        <p class="muted">Rendering paused</p>
        <p class="faint">Restoring the graphics context.</p>
      </div>
      <div v-else-if="webglFailed" class="overlay">
        <Icon name="alert" :size="26" class="overlay-glyph" />
        <p class="muted">3D preview unavailable</p>
        <p class="faint">
          This machine could not start WebGL. Save still works from the Reconstruct panel.
        </p>
      </div>
      <div v-else-if="hasResult && !preview.previewable" class="overlay">
        <Icon name="wireframe" :size="26" class="overlay-glyph" />
        <p class="muted">{{ preview.label }}</p>
        <p class="faint">{{ preview.hint }}</p>
      </div>
      <div v-else-if="loadFailed || (!data && hasResult)" class="overlay">
        <Icon name="alert" :size="26" class="overlay-glyph" />
        <p class="muted">Mesh reconstructed but preview could not load</p>
        <p class="faint">Save still works from the Reconstruct panel.</p>
      </div>
      <div v-else-if="!data && compact" class="overlay">
        <p class="faint">The mesh appears once tracking locks on.</p>
      </div>
      <div v-else-if="!data && !hasResult" class="overlay">
        <Icon name="wireframe" :size="30" class="overlay-glyph" />
        <p class="muted">No reconstruction yet</p>
        <p class="faint">Reconstruct a scan to preview the mesh here.</p>
      </div>
      <div v-else-if="!compact" class="hint faint">Drag to orbit, scroll to zoom</div>
    </div>
  </div>
</template>

<style scoped>
.viewer {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  width: 100%;
  height: 100%;
  min-height: 360px;
}
.stage {
  position: relative;
  flex: 1;
  min-height: 0;
  border: var(--stroke-1) solid var(--line);
  border-radius: var(--r-lg);
  overflow: hidden;
  background: var(--viewport);
}
.canvas-host {
  width: 100%;
  height: 100%;
}
.canvas-host:focus-visible {
  outline: var(--stroke-2) solid var(--accent);
  outline-offset: calc(-1 * var(--stroke-2));
}
.vignette {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: radial-gradient(
    120% 120% at 50% 45%,
    transparent 58%,
    color-mix(in srgb, var(--viewport) 70%, transparent) 100%
  );
}
.overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  text-align: center;
  pointer-events: none;
}
.overlay-glyph {
  color: var(--ink-lo);
  margin-bottom: var(--space-1);
}
.hint {
  position: absolute;
  bottom: var(--space-3);
  left: var(--space-3);
  font-size: var(--text-2xs);
  pointer-events: none;
}
</style>
