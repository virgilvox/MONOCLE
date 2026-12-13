<script setup lang="ts">
/**
 * The output/export choice: what product a scan yields. `mesh` runs on any
 * backend; the richer products (point cloud, Gaussian splat, COLMAP) are native
 * to Depth Anything 3, so they are disabled until it is the selected model. A
 * splat also asks how it is made: quick from the depth with any model size, or
 * learned with Giant.
 */
import type { ReconstructOutput, SplatSource } from '@monoclejs/protocol'
import { computed } from 'vue'
import { GAUSSIAN_CHECKPOINT, OUTPUT_KINDS, SPLAT_SOURCES } from '../lib/outputs'

const props = defineProps<{
  /** The output currently in effect (already coerced to mesh off Depth Anything 3). */
  output: ReconstructOutput
  /** True when the selected backend can emit the rich products. */
  richAvailable: boolean
  /** The selected DA3 checkpoint: only Giant has a learned splat. */
  checkpoint: string
  /** The splat source chosen (before coercion). */
  splat: SplatSource
  locked: boolean
}>()

const emit = defineEmits<{
  change: [output: ReconstructOutput]
  splat: [source: SplatSource]
}>()

const selectedKind = computed(
  () => OUTPUT_KINDS.find((k) => k.id === props.output) ?? OUTPUT_KINDS[0]!,
)
const hasGiant = computed(() => props.checkpoint === GAUSSIAN_CHECKPOINT)

// The one-line note under the select: the kind's own note, plus a nudge when a
// rich product is picked but the selected model cannot yet produce it.
const hint = computed(() => {
  const kind = selectedKind.value
  if (kind.richOnly && !props.richAvailable) {
    return 'Pick Depth Anything 3 in Advanced to enable this output.'
  }
  return kind.note
})

const splatHint = computed(() => {
  if (props.splat === 'learned' && !hasGiant.value) {
    return 'Set the model size to Giant in Advanced for a learned splat; until then this makes a quick one.'
  }
  return SPLAT_SOURCES.find((s) => s.id === props.splat)?.note ?? ''
})

function optionDisabled(kind: (typeof OUTPUT_KINDS)[number]): boolean {
  return Boolean(kind.richOnly && !props.richAvailable)
}

function optionSuffix(kind: (typeof OUTPUT_KINDS)[number]): string {
  return kind.richOnly && !props.richAvailable ? ' (needs Depth Anything 3)' : ''
}

function onChange(event: Event): void {
  emit('change', (event.target as HTMLSelectElement).value as ReconstructOutput)
}

function onSplat(event: Event): void {
  emit('splat', (event.target as HTMLSelectElement).value as SplatSource)
}
</script>

<template>
  <div class="outputs">
    <label class="field">
      <span class="faint">Output</span>
      <select :value="output" :disabled="locked" @change="onChange">
        <option
          v-for="kind in OUTPUT_KINDS"
          :key="kind.id"
          :value="kind.id"
          :disabled="optionDisabled(kind)"
        >
          {{ kind.label }}{{ optionSuffix(kind) }}
        </option>
      </select>
      <span class="faint note">{{ hint }}</span>
    </label>
    <label v-if="output === 'gaussian'" class="field">
      <span class="faint">Splat</span>
      <select :value="splat" :disabled="locked" @change="onSplat">
        <option v-for="source in SPLAT_SOURCES" :key="source.id" :value="source.id">
          {{ source.label }}{{ source.id === 'learned' && !hasGiant ? ' (needs Giant)' : '' }}
        </option>
      </select>
      <span class="faint note">{{ splatHint }}</span>
    </label>
  </div>
</template>

<style scoped>
.outputs {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  font-size: var(--text-xs);
}
.note {
  font-size: var(--text-2xs);
  line-height: var(--leading-normal);
}
</style>
