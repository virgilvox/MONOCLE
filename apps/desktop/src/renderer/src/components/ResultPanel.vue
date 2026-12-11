<script setup lang="ts">
/**
 * The Result step: build the model, follow its progress, review and save it,
 * then start the next scan.
 */
import Icon from './Icon.vue'
import ReconstructPanel from './ReconstructPanel.vue'
import { useScanSession } from '../composables/useScanSession'
import { methodInfo } from '../lib/methods'
import { useCaptureStore } from '../stores/capture'
import { useEngineStore } from '../stores/engine'
import { useSetupStore } from '../stores/setup'

const capture = useCaptureStore()
const engine = useEngineStore()
const session = useScanSession()
const setup = useSetupStore()
</script>

<template>
  <div class="result stack">
    <ReconstructPanel
      :status="engine.status"
      :progress="engine.progress"
      :reconstructing="capture.reconstructing"
      :can-reconstruct="session.canReconstruct.value"
      :result="capture.result"
      :error="capture.reconstructError"
      :saved-path="capture.savedPath"
      :method-label="methodInfo(setup.method).label"
      @reconstruct="session.reconstruct"
      @cancel="session.cancelReconstruct"
      @save="(r) => capture.saveArtifact(r.sourcePath, r.defaultName)"
      @reveal="capture.reveal"
    />
    <button
      v-if="
        capture.usesCamera &&
        !capture.reconstructing &&
        (capture.result || capture.reconstructError)
      "
      class="quiet new-scan"
      @click="session.newScan"
    >
      <Icon name="new-scan" :size="14" />
      New scan
    </button>
  </div>
</template>

<style scoped>
.result {
  gap: var(--space-3);
}
.new-scan {
  align-self: center;
}
</style>
