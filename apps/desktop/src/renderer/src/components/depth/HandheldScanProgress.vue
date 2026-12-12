<script setup lang="ts">
/**
 * A hand-held depth scan while it runs: how tracking is going, what would
 * help, and how much has been fused. The surface itself is in the viewport.
 */
import { computed } from 'vue'
import { injectHandheldScan } from '../../composables/useHandheldScan'
import { adviceText, trackingLine } from '../../lib/depth/handheldGuidance'
import { useCaptureStore } from '../../stores/capture'

const handheld = injectHandheldScan()
const capture = useCaptureStore()

const line = computed(() =>
  handheld.phase.value === 'saving'
    ? { text: 'Saving the scan.', tone: 'ok' as const }
    : trackingLine(handheld.status.value),
)
const advice = computed(() => {
  const status = handheld.status.value
  return status ? adviceText(status.advice, capture.handheldPreset) : null
})
const rate = computed(() => {
  const status = handheld.status.value
  if (!status || status.frames === 0) return null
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
</style>
