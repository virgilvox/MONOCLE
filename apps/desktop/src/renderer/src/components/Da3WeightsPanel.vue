<script setup lang="ts">
/**
 * One optional larger Depth Anything 3 size, offered once the DA3 pack is in:
 * Large places cameras better than Base, Giant adds the learned Gaussian splat.
 * Both are licensed for non-commercial use only, so the licence is stated
 * before the download button, never after.
 */
import { computed } from 'vue'
import type { Da3ExtraSize } from '../../../shared/ipc'
import { useDa3Store } from '../stores/da3'
import Icon from './Icon.vue'

const props = defineProps<{ size: Da3ExtraSize }>()

const COPY: Record<Da3ExtraSize, { title: string; use: string }> = {
  large: {
    title: 'Large model',
    use: 'Places the cameras more accurately than Base, more slowly.',
  },
  giant: {
    title: 'Giant model',
    use: "Makes Depth Anything 3's own learned Gaussian splat. Needs a graphics card with about 12 GB to spare; a 16 GB Mac runs out of memory, and makes the quick splat instead.",
  },
}

const da3 = useDa3Store()
const weights = computed(() => da3.weights(props.size))
const copy = computed(() => COPY[props.size])
const label = computed(() => (props.size === 'large' ? 'Large' : 'Giant'))
const sizeGb = computed(() => ((weights.value?.sizeBytes ?? 0) / 1e9).toFixed(1))
/** Another download is running, so this one waits. */
const blocked = computed(
  () => da3.installing || Boolean(da3.large?.installing) || Boolean(da3.giant?.installing),
)
</script>

<template>
  <div v-if="weights" class="large">
    <div class="head">
      <span class="title">{{ copy.title }}</span>
      <span v-if="weights.installed" class="badge ok">
        <Icon name="check" :size="12" /> Downloaded
      </span>
      <span v-else class="badge">Optional &middot; {{ sizeGb }} GB</span>
    </div>
    <p class="msg faint">
      {{ copy.use }} Licensed
      <a :href="weights.licenceUrl" target="_blank" rel="noreferrer">{{ weights.licence }}</a
      >: free for non-commercial use only. Once downloaded, pick {{ label }} as the Model size
      above.
    </p>

    <template v-if="weights.installing">
      <p class="msg" aria-live="polite">{{ da3.progress?.message ?? 'Preparing…' }}</p>
      <div
        class="bar"
        role="progressbar"
        :aria-label="`Depth Anything 3 ${label} download`"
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
      <button
        v-if="weights.installed"
        class="ghost"
        :disabled="blocked"
        @click="da3.removeWeights(size)"
      >
        <Icon name="cancel" :size="13" /> Remove
      </button>
      <button v-else class="primary" :disabled="blocked" @click="da3.installWeights(size)">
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
