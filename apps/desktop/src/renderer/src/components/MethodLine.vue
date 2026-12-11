<script setup lang="ts">
/**
 * One line at the top of the Scan step naming what the scan will use, with a
 * way back into the setup to change it.
 */
import { computed } from 'vue'
import Icon from './Icon.vue'
import { methodInfo, methodSummary } from '../lib/methods'
import { useCaptureStore } from '../stores/capture'
import { useSetupStore } from '../stores/setup'

const setup = useSetupStore()
const capture = useCaptureStore()

const parts = computed(() => methodSummary(setup.method, capture.depthModel))
const icon = computed(() => methodInfo(setup.method).icon)
</script>

<template>
  <div class="method-line">
    <Icon :name="icon" :size="16" class="glyph" />
    <p class="parts" :title="parts.join(', ')">
      <template v-for="(part, index) in parts" :key="part">
        <span :class="index === 0 ? 'strong' : 'faint'">{{ part }}</span>
        <span v-if="index < parts.length - 1" class="sep faint" aria-hidden="true">/</span>
      </template>
    </p>
    <button class="ghost change" :disabled="capture.scanning" @click="setup.reopen">Change</button>
  </div>
</template>

<style scoped>
.method-line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: var(--stroke-1) solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface-1);
}
.glyph {
  color: var(--accent);
  flex: none;
}
.parts {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--space-1);
  font-size: var(--text-xs);
}
.strong {
  color: var(--ink-hi);
  font-weight: var(--weight-semibold);
}
.sep {
  opacity: 0.6;
}
.change {
  flex: none;
  font-size: var(--text-xs);
  padding: var(--space-1) var(--space-2);
}
</style>
