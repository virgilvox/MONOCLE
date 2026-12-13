<script setup lang="ts">
/**
 * The Photogrammetry method's options (PhotogrammetryOptions in
 * @monoclejs/protocol): which engine builds the model, how detailed Object
 * Capture makes it, and where the COLMAP engine gets its depth.
 */
import type { PhotogrammetryOptions } from '@monoclejs/protocol'
import { computed } from 'vue'

const props = defineProps<{ options: Required<PhotogrammetryOptions>; locked: boolean }>()
const emit = defineEmits<{ change: [options: PhotogrammetryOptions] }>()

const ENGINES = [
  {
    id: 'auto',
    label: 'Automatic',
    note: 'Object Capture on a Mac with macOS 12 or later, COLMAP everywhere else.',
  },
  {
    id: 'apple',
    label: 'Apple Object Capture',
    note: "Apple's photogrammetry: a textured model from the photos alone. macOS 12 or later.",
  },
  {
    id: 'colmap',
    label: 'COLMAP',
    note: 'Any computer. COLMAP places the cameras from the photos, Depth Anything gives the depth.',
  },
] as const

const DETAILS = [
  { id: 'preview', label: 'Preview' },
  { id: 'reduced', label: 'Reduced' },
  { id: 'medium', label: 'Medium' },
  { id: 'full', label: 'Full' },
  { id: 'raw', label: 'Raw' },
] as const

const DEPTHS = [
  { id: 'auto', label: 'Automatic', note: 'Depth Anything 3 when its download is installed.' },
  {
    id: 'da3',
    label: 'Depth Anything 3',
    note: 'Runs at the cameras COLMAP found: the most accurate. Needs the download.',
  },
  {
    id: 'da2',
    label: 'Depth Anything V2',
    note: "Always installed. Fitted to COLMAP's points; coarser.",
  },
] as const

const engineNote = computed(() => ENGINES.find((e) => e.id === props.options.engine)?.note ?? '')
const depthNote = computed(() => DEPTHS.find((d) => d.id === props.options.depth)?.note ?? '')
const showsDetail = computed(() => props.options.engine !== 'colmap')
const showsDepth = computed(() => props.options.engine !== 'apple')

function pick(key: keyof PhotogrammetryOptions, event: Event): void {
  emit('change', { [key]: (event.target as HTMLSelectElement).value })
}
</script>

<template>
  <section class="photogrammetry stack">
    <label class="field">
      <span class="faint">Engine</span>
      <select :value="options.engine" :disabled="locked" @change="pick('engine', $event)">
        <option v-for="engine in ENGINES" :key="engine.id" :value="engine.id">
          {{ engine.label }}
        </option>
      </select>
      <span class="faint note">{{ engineNote }}</span>
    </label>
    <label v-if="showsDetail" class="field">
      <span class="faint">Object Capture detail</span>
      <select :value="options.detail" :disabled="locked" @change="pick('detail', $event)">
        <option v-for="detail in DETAILS" :key="detail.id" :value="detail.id">
          {{ detail.label }}
        </option>
      </select>
      <span class="faint note">More detail takes longer and makes a larger file.</span>
    </label>
    <label v-if="showsDepth" class="field">
      <span class="faint">COLMAP depth</span>
      <select :value="options.depth" :disabled="locked" @change="pick('depth', $event)">
        <option v-for="depth in DEPTHS" :key="depth.id" :value="depth.id">
          {{ depth.label }}
        </option>
      </select>
      <span class="faint note">{{ depthNote }}</span>
    </label>
  </section>
</template>

<style scoped>
.photogrammetry {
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
