<script setup lang="ts">
/** How far the Ciclop's current run has got, with a way to stop it. */
import { computed } from 'vue'
import Icon from '../Icon.vue'
import { injectCiclopRun } from '../../composables/useCiclopRun'
import { useCiclopStore } from '../../stores/ciclop'

const props = withDefaults(defineProps<{ stoppable?: boolean }>(), { stoppable: true })

const run = injectCiclopRun()
const ciclop = useCiclopStore()

const label = computed(() => {
  const at = `${run.done.value} of ${run.total.value}`
  switch (run.running.value) {
    case 'turntable':
      return `View ${at}`
    case 'laser':
      return `Laser step ${at}`
    case 'calibrate-pattern':
      return run.done.value >= run.total.value
        ? 'Working out the calibration'
        : `Pattern view ${at}`
    case 'calibrate-platform':
      return run.done.value >= run.total.value ? 'Working out the calibration' : `Laser line ${at}`
    case 'depth-turntable':
      return run.done.value >= run.total.value ? 'Building the surface' : `Stop ${at}`
    case 'calibrate-depth':
      return run.done.value >= run.total.value ? 'Working out the axis' : `Board view ${at}`
    default:
      return ''
  }
})
const percent = computed(() => Math.min(100, Math.round(run.progress.value * 100)))
</script>

<template>
  <div class="progress stack">
    <div class="line">
      <span class="label">{{ label }}</span>
      <span class="numeric faint">{{ ciclop.position.toFixed(1) }}°</span>
    </div>
    <div
      class="bar"
      role="progressbar"
      :aria-valuenow="percent"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-label="label"
    >
      <span :style="{ width: `${Math.max(2, percent)}%` }"></span>
    </div>
    <button
      v-if="props.stoppable && run.done.value < run.total.value"
      class="quiet"
      @click="run.cancel"
    >
      <Icon name="stop" :size="12" />
      Stop
    </button>
  </div>
</template>

<style scoped>
.progress {
  gap: var(--space-2);
}
.line {
  display: flex;
  justify-content: space-between;
  font-size: var(--text-sm);
}
.label {
  color: var(--ink-hi);
}
.bar {
  height: 6px;
  border-radius: 3px;
  background: var(--surface-2);
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.2s ease;
}
.quiet {
  align-self: center;
}
</style>
