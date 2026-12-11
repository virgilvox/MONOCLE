<script setup lang="ts">
import Icon from './Icon.vue'
import type { MediaKind } from '../../../shared/ipc'

defineProps<{
  /** True while the sidecar is decoding and selecting keyframes. */
  importing: boolean
  /** True while a reconstruction (including one started by an import) is running. */
  reconstructing: boolean
  /** True when the inference engine is ready to accept a job. */
  ready: boolean
  /** The depth recording scanner: the import is the whole capture step. */
  recordingOnly?: boolean
}>()

const emit = defineEmits<{
  import: [kind: MediaKind]
  cancel: []
}>()
</script>

<template>
  <section class="panel import">
    <h2>{{ recordingOnly ? 'Import a recording' : 'Or import' }}</h2>
    <div class="stack">
      <template v-if="!importing && recordingOnly">
        <button class="cta" :disabled="!ready || reconstructing" @click="emit('import', 'folder')">
          <Icon name="import" :size="15" />
          Choose the recording folder
        </button>
        <p class="faint hint">
          A Stray Scanner export from an iPhone with LiDAR, or a TUM or ETH3D RGB-D folder. The
          model is built as soon as it is read.
        </p>
      </template>
      <template v-else-if="!importing">
        <button :disabled="!ready || reconstructing" @click="emit('import', 'video')">
          <Icon name="import" :size="15" />
          A video
        </button>
        <button
          :disabled="!ready || reconstructing"
          title="A folder of photos, or a Stray Scanner, TUM or ETH3D depth recording"
          @click="emit('import', 'folder')"
        >
          <Icon name="import" :size="15" />
          A folder of photos or a depth recording
        </button>
      </template>
      <template v-else>
        <!-- Decoding and keyframe selection can take a while on a long video, so
             show a live busy state, not just a relabeled button. -->
        <div class="busy" role="status" aria-live="polite">
          <div class="bar indeterminate" aria-hidden="true">
            <div class="fill"></div>
          </div>
          <p class="faint hint">Reading the recording</p>
        </div>
        <button @click="emit('cancel')">
          <Icon name="cancel" :size="15" />
          Cancel import
        </button>
      </template>
      <p v-if="!ready" class="faint hint">Waiting for the engine to start.</p>
    </div>
  </section>
</template>

<style scoped>
.import button {
  width: 100%;
}
.hint {
  font-size: var(--text-xs);
}
.busy {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.busy .hint {
  margin: 0;
}
/* The same indeterminate sweep as the pack panel's download bar. */
.bar {
  height: 6px;
  border-radius: var(--r-full);
  background: var(--line);
  overflow: hidden;
}
.fill {
  height: 100%;
  background: var(--accent);
}
.bar.indeterminate .fill {
  width: 40%;
  animation: slide 1.1s ease-in-out infinite;
}
@keyframes slide {
  0% {
    margin-left: -40%;
  }
  100% {
    margin-left: 100%;
  }
}
@media (prefers-reduced-motion: reduce) {
  .bar.indeterminate .fill {
    animation: none;
    width: 100%;
    opacity: 0.5;
  }
}
</style>
