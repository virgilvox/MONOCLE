<script setup lang="ts">
/**
 * The optional Depth Anything 3 Large weights, offered once the DA3 pack is in.
 * Large places cameras better than Base but is licensed for non-commercial use
 * only, so the licence is stated before the download button, never after.
 */
import { computed } from 'vue'
import { useDa3Store } from '../stores/da3'
import Icon from './Icon.vue'

const da3 = useDa3Store()
const sizeGb = computed(() => ((da3.large?.sizeBytes ?? 0) / 1e9).toFixed(1))
</script>

<template>
  <div v-if="da3.large" class="large">
    <div class="head">
      <span class="title">Large model</span>
      <span v-if="da3.large.installed" class="badge ok">
        <Icon name="check" :size="12" /> Downloaded
      </span>
      <span v-else class="badge">Optional &middot; {{ sizeGb }} GB</span>
    </div>
    <p class="msg faint">
      Places the cameras more accurately than Base, more slowly. Licensed
      <a :href="da3.large.licenceUrl" target="_blank" rel="noreferrer">{{ da3.large.licence }}</a
      >: free for non-commercial use only. Once downloaded, pick Large as the Model size above.
    </p>

    <template v-if="da3.large.installing">
      <p class="msg" aria-live="polite">{{ da3.progress?.message ?? 'Preparing…' }}</p>
      <div
        class="bar"
        role="progressbar"
        aria-label="Depth Anything 3 Large download"
        :aria-valuenow="da3.percent ?? undefined"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div class="fill" :style="{ width: `${da3.percent ?? 0}%` }"></div>
      </div>
      <div class="row">
        <span class="faint">{{ da3.percent !== null ? `${da3.percent}%` : 'Downloading…' }}</span>
        <button class="ghost" @click="da3.cancel()">Cancel</button>
      </div>
    </template>
    <div v-else class="row end">
      <button v-if="da3.large.installed" class="ghost" @click="da3.removeLarge()">
        <Icon name="cancel" :size="13" /> Remove
      </button>
      <button v-else class="primary" @click="da3.installLarge()">
        <Icon name="import" :size="14" /> Download
      </button>
    </div>
  </div>
</template>

<style scoped>
.large {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-2);
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}
.title {
  font-size: var(--text-xs);
  font-weight: 600;
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--text-2xs);
  color: var(--ink-lo);
}
.badge.ok {
  color: var(--accent);
}
.msg {
  font-size: var(--text-xs);
  margin: 0;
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
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.row.end {
  justify-content: flex-end;
}
</style>
