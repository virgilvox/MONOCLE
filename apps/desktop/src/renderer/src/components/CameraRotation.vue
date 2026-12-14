<script setup lang="ts">
/**
 * Which way up the webcam's image is: for a camera mounted on its side or
 * upside down. Scan frames are turned before they are kept, so every method
 * sees the object upright.
 */
import Segmented from './Segmented.vue'
import type { Rotation } from '../lib/frameRotation'

defineProps<{ modelValue: Rotation; disabled?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: Rotation] }>()

const TURNS: { value: Rotation; label: string; title: string }[] = [
  { value: 0, label: 'Upright', title: 'The image as the camera gives it' },
  { value: 90, label: 'Right', title: 'Turn the image a quarter turn clockwise' },
  { value: 180, label: 'Upside down', title: 'Turn the image half a turn' },
  { value: 270, label: 'Left', title: 'Turn the image a quarter turn anticlockwise' },
]
</script>

<template>
  <div class="field">
    <span class="small faint">Turn the image</span>
    <Segmented
      label="Turn the image"
      :options="TURNS"
      :model-value="modelValue"
      :disabled="disabled"
      @update:model-value="emit('update:modelValue', $event)"
    />
  </div>
</template>

<style scoped>
.field {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
</style>
