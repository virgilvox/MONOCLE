<script setup lang="ts">
/**
 * A hand-held depth scan while it runs: how tracking is going, what would
 * help, and how much has been fused. After Finish, the rebuild from the
 * recorded frames, which the user may skip for the live surface. The surface
 * itself is in the viewport.
 */
import { computed } from 'vue'
import { injectHandheldScan } from '../../composables/useHandheldScan'
import { adviceText, refiningLine, trackingLine } from '../../lib/depth/handheldGuidance'
import { useCaptureStore } from '../../stores/capture'

const handheld = injectHandheldScan()
const capture = useCaptureStore()

const refining = computed(() => handheld.phase.value === 'refining')
const line = computed(() => {
  if (refining.value)
    return { text: refiningLine(handheld.refineProgress.value), tone: 'ok' as const }
  if (handheld.phase.value === 'saving') return { text: 'Saving the scan.', tone: 'ok' as const }
  return trackingLine(handheld.status.value)
})
const percent = computed(() => {
  const progress = handheld.refineProgress.value
  return progress && progress.total > 0 ? Math.round((100 * progress.done) / progress.total) : 0
})
const advice = computed(() => {
  const status = handheld.status.value
  return status && !refining.value ? adviceText(status.advice, capture.handheldPreset) : null
})
const rate = computed(() => {
  const status = handheld.status.value
  if (!status || status.frames === 0 || refining.value) return null
  const parts = [
    `${Math.round(status.fps)} frames a second`,
    `${status.trackMs} ms each`,
    status.colour ? 'depth and colour' : 'depth only',
  ]
  if (status.skipped > 0) parts.push(`${status.skipped.toLocaleString()} skipped`)
  return parts.join(', ')
})
</script>

<template>
  <div class="progress stack">
    <p class="line" :class="line.tone" role="status">{{ line.text }}</p>
    <template v-if="refining">
      <div
        class="bar"
        role="progressbar"
        aria-label="Rebuilding the surface"
        :aria-valuenow="percent"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div class="fill" :style="{ width: `${percent}%` }"></div>
      </div>
      <button class="ghost skip" @click="handheld.skipRefine()">Use the live surface</button>
    </template>
    <p v-if="advice" class="advice small" role="alert">{{ advice }}</p>
    <p v-if="rate" class="numeric small faint">{{ rate }}</p>
  </div>
</template>

<style scoped>
.progress {
  gap: var(--space-1);
}
.line {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--ink-hi);
}
.line.warn,
.advice {
  color: var(--warn);
}
.line.error {
  color: var(--danger);
}
.small {
  font-size: var(--text-xs);
  line-height: 1.4;
}
.bar {
  height: 4px;
  border-radius: 2px;
  background: var(--line);
  overflow: hidden;
}
.fill {
  height: 100%;
  background: var(--accent);
}
.skip {
  align-self: flex-start;
}
</style>
