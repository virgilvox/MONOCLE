<script setup lang="ts">
/**
 * What a scan produces: whether to capture colour, and the output (mesh,
 * point cloud, splat, COLMAP model). The method itself is chosen with Change
 * at the top of the Scan step; model and quality levers live in Advanced.
 */
import type { ReconstructOutput, SplatSource } from '@monoclejs/protocol'
import { computed } from 'vue'
import OutputSelect from './OutputSelect.vue'
import { SCAN_PRESETS } from '../lib/presets'

const props = defineProps<{
  /** The preset in effect, whose colour default the checkbox is judged against. */
  selected: string
  color: boolean
  /** The output in effect, already coerced to what the backend can produce. */
  output: ReconstructOutput
  /** True when the selected backend can emit the rich outputs. */
  supportsRichOutput: boolean
  /** The DA3 checkpoint, so the splat choice can flag a missing Giant. */
  checkpoint: string
  /** How a Gaussian splat is made. */
  splat: SplatSource
  locked: boolean
}>()

const emit = defineEmits<{
  'color-override': [color: boolean | null]
  output: [output: ReconstructOutput]
  splat: [source: SplatSource]
}>()

const activePreset = computed(
  () => SCAN_PRESETS.find((p) => p.id === props.selected) ?? SCAN_PRESETS[0]!,
)

// A color choice that matches the preset default is cleared, so state stays honest.
function onColorChange(event: Event): void {
  const value = (event.target as HTMLInputElement).checked
  emit('color-override', value === activePreset.value.color ? null : value)
}
</script>

<template>
  <section class="panel">
    <h2>Output</h2>
    <div class="core-fields">
      <label class="check">
        <input type="checkbox" :checked="color" :disabled="locked" @change="onColorChange" />
        <span>Capture color</span>
      </label>

      <OutputSelect
        :output="output"
        :rich-available="supportsRichOutput"
        :checkpoint="checkpoint"
        :splat="splat"
        :locked="locked"
        @change="emit('output', $event)"
        @splat="emit('splat', $event)"
      />
    </div>
  </section>
</template>

<style scoped>
.core-fields {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.check {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-xs);
}
.check input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
}
</style>
