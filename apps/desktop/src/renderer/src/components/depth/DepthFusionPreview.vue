<script setup lang="ts">
/**
 * The depth camera's view through the fusion worker: the live depth until a
 * scan begins, then the surface fused so far (from the turntable's stop, or
 * from where the hand-held camera is). The worker draws into this canvas
 * itself (it owns it as an OffscreenCanvas), so depth frames never pass
 * through the page.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { injectCiclopRun } from '../../composables/useCiclopRun'
import { injectHandheldScan } from '../../composables/useHandheldScan'
import { injectSensorRelay } from '../../composables/useSensorRelay'
import { useCaptureStore } from '../../stores/capture'

const relay = injectSensorRelay()
const run = injectCiclopRun()
const handheld = injectHandheldScan()
const capture = useCaptureStore()
const canvas = ref<HTMLCanvasElement | null>(null)

onMounted(() => {
  const element = canvas.value
  if (element) relay.fusion.showPreviewIn(element.transferControlToOffscreen())
})

// The worker keeps a finished scan's surface on show; once the capture is
// cleared (Scan again, New scan), back to the live depth.
watch(
  () => capture.fusedMeshStaged,
  (staged) => {
    if (!staged) void relay.fusion.call('release', {}).catch(() => undefined)
  },
)

const caption = computed(() => {
  if (run.running.value === 'depth-turntable') return 'The surface fused so far'
  if (handheld.phase.value === 'scanning') {
    return 'The surface fused so far, as the depth camera sees it'
  }
  if (capture.fusedMeshStaged) return 'The surface from this scan.'
  const status = relay.status.value
  if (status === 'starting') return 'Opening the depth camera'
  if (status !== 'streaming') return 'The depth camera is off. Start it in the panel.'
  const fps = relay.workerStats.value?.fps
  const rate = fps ? `, ${Math.round(fps)} frames a second` : ''
  return `Live depth${rate}. Brighter is nearer.`
})
</script>

<template>
  <div class="depth-view">
    <canvas
      ref="canvas"
      :class="{ hidden: relay.status.value !== 'streaming' }"
      aria-label="The depth camera's view: the live depth, or the surface fused so far"
    ></canvas>
    <p class="caption small" role="status">{{ caption }}</p>
  </div>
</template>

<style scoped>
.depth-view {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  background: var(--viewport);
}
canvas {
  max-width: 100%;
  max-height: calc(100% - 2.5rem);
  object-fit: contain;
}
canvas.hidden {
  visibility: hidden;
}
.caption {
  margin: 0;
  color: var(--ink-lo);
}
.small {
  font-size: var(--text-xs);
}
</style>
