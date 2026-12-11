<script setup lang="ts">
import type { CaptureMotion } from '@monoclejs/protocol'
import Icon from './Icon.vue'
import type { IconName } from './icons/registry'

/**
 * Asks what will move during an Object scan. The user decides per scan; the
 * sidecar tracks and masks differently for each (pipelines/scan_engine.py).
 */
defineProps<{
  motion: CaptureMotion
  locked: boolean
}>()

const emit = defineEmits<{ 'update:motion': [value: CaptureMotion] }>()

const OPTIONS: { id: CaptureMotion; label: string; hint: string; icon: IconName }[] = [
  {
    id: 'camera',
    label: 'Move the camera',
    hint: 'Carry the camera around a still object.',
    icon: 'move-camera',
  },
  {
    id: 'object',
    label: 'Turn the object',
    hint: 'The camera stays still. Turn the object, e.g. on a lazy Susan.',
    icon: 'turn-object',
  },
]
</script>

<template>
  <div class="motion" role="radiogroup" aria-label="What moves during the scan">
    <button
      v-for="option in OPTIONS"
      :key="option.id"
      type="button"
      role="radio"
      class="option"
      :class="{ active: motion === option.id }"
      :aria-checked="motion === option.id"
      :disabled="locked"
      @click="emit('update:motion', option.id)"
    >
      <span class="label">
        <Icon :name="option.icon" :size="15" />
        {{ option.label }}
      </span>
      <span class="hint faint">{{ option.hint }}</span>
    </button>
  </div>
</template>

<style scoped>
.motion {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-2);
}
.option {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  /* Top-aligned, so cards of different heights line up their titles. */
  justify-content: flex-start;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-3);
  border: var(--stroke-1) solid var(--line);
  border-radius: var(--r-md);
  background: transparent;
  color: var(--ink-lo);
  text-align: left;
  cursor: pointer;
}
.option:hover:not(:disabled) {
  color: var(--ink);
}
.option.active {
  color: var(--ink);
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}
.option:disabled {
  cursor: default;
  opacity: 0.6;
}
.label {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
}
.hint {
  font-size: var(--text-2xs);
  line-height: 1.35;
}
</style>
