<script setup lang="ts">
import BrandMark from './BrandMark.vue'
import Icon from './Icon.vue'
import StatusIndicator, { type Status } from './StatusIndicator.vue'

defineProps<{ engineLabel: string; engineState: Status; settingsOpen: boolean }>()
const emit = defineEmits<{ toggleSettings: [] }>()
</script>

<template>
  <header class="app-header">
    <div class="brand">
      <BrandMark :size="26" />
      <span class="name">MONO<span class="name-accent">CLE</span></span>
    </div>
    <span class="tagline faint">Webcam 3D scanning</span>
    <span class="spacer"></span>
    <div class="engine-badge" :title="`Inference engine: ${engineLabel}`">
      <StatusIndicator :state="engineState" :label="`Engine ${engineLabel}`" />
      <span class="faint">Engine</span>
      <span class="engine-value">{{ engineLabel }}</span>
    </div>
    <button
      class="settings"
      :class="{ open: settingsOpen }"
      :aria-pressed="settingsOpen"
      @click="emit('toggleSettings')"
    >
      <Icon name="settings" :size="15" />
      Settings
    </button>
  </header>
</template>

<style scoped>
.app-header {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-3) var(--space-4);
  border-bottom: var(--stroke-1) solid var(--line);
  background: var(--surface-1);
}
.brand {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
.name {
  font-family: var(--font-display);
  font-weight: var(--weight-bold);
  font-size: var(--text-md);
  letter-spacing: var(--tracking-wide);
  color: var(--ink-hi);
}
.name-accent {
  color: var(--accent);
}
.tagline {
  font-size: var(--text-xs);
}
.engine-badge {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-3);
  border: var(--stroke-1) solid var(--line);
  border-radius: var(--r-full);
  font-size: var(--text-xs);
}
.engine-value {
  color: var(--ink-hi);
  font-variant-numeric: tabular-nums;
}
.settings {
  gap: var(--space-2);
  font-size: var(--text-xs);
}
.settings.open {
  border-color: var(--accent);
  background: var(--accent-tint);
  color: var(--ink-hi);
}
</style>
