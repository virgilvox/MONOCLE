<script setup lang="ts">
/**
 * The first-run setup, also opened from the Scan step and Settings: what the
 * user scans with, how the model is built, and for an object scan which depth
 * model runs. Every choice applies at once (stores/setup); Start scanning only
 * marks the setup done.
 */
import type { DepthModel } from '@monoclejs/protocol'
import { computed } from 'vue'
import ChoiceList, { type Choice } from './ChoiceList.vue'
import Da3PackPanel from './Da3PackPanel.vue'
import Icon from './Icon.vue'
import {
  DEPTH_MODELS,
  methodInfo,
  methodsFor,
  SCANNERS,
  type MethodId,
  type ScannerKind,
} from '../lib/methods'
import { useCaptureStore } from '../stores/capture'
import { useDa3Store } from '../stores/da3'
import { useSetupStore } from '../stores/setup'

defineProps<{
  /** What Automatic runs on this machine (lib/scanEngine objectScanDetail). */
  engineDetail: string
}>()

const setup = useSetupStore()
const capture = useCaptureStore()
const da3 = useDa3Store()

const scannerChoices = computed<Choice<ScannerKind>[]>(() =>
  SCANNERS.map((s) => ({ id: s.kind, label: s.label, description: s.description, icon: s.icon })),
)

const methodChoices = computed<Choice<MethodId>[]>(() =>
  methodsFor(setup.scanner).map((m) => ({
    id: m.id,
    label: m.label,
    description: m.description,
    icon: m.icon,
    badge: m.needsDa3 && !da3.installed ? 'Download' : undefined,
  })),
)

/** DA3 is part of what was chosen, so its download belongs on this screen. */
const wantsDa3 = computed(
  () =>
    methodInfo(setup.method).needsDa3 ||
    (setup.method === 'object' && capture.depthModel === 'da3'),
)

function pickModel(model: DepthModel): void {
  setup.chooseDepthModel(model)
}
</script>

<template>
  <div class="setup stack" aria-label="Set up">
    <header class="head">
      <h2 class="title">{{ setup.setupDone ? 'Scanner and method' : 'Set up MONOCLE' }}</h2>
      <p v-if="!setup.setupDone" class="faint lede">
        Two questions. You can change both later from the Scan step.
      </p>
    </header>

    <section class="block">
      <h3>What do you scan with?</h3>
      <ChoiceList
        label="Scanner"
        :choices="scannerChoices"
        :selected="setup.scanner"
        :disabled="capture.scanning"
        @select="setup.chooseScanner"
      />
    </section>

    <section class="block">
      <h3>How should it scan?</h3>
      <ChoiceList
        label="Method"
        :choices="methodChoices"
        :selected="setup.method"
        :disabled="capture.scanning"
        @select="setup.chooseMethod"
      />

      <div v-if="setup.method === 'object'" class="model">
        <span class="faint small">Depth model</span>
        <div class="segmented" role="radiogroup" aria-label="Depth model">
          <button
            v-for="model in DEPTH_MODELS"
            :key="model.id"
            type="button"
            role="radio"
            :aria-checked="capture.depthModel === model.id"
            :class="{ active: capture.depthModel === model.id }"
            :disabled="capture.scanning"
            @click="pickModel(model.id)"
          >
            {{ model.label }}
          </button>
        </div>
        <p class="faint small">
          <template v-if="capture.depthModel === 'auto'"
            >On this machine: {{ engineDetail }}.</template
          >
          <template v-else>{{
            DEPTH_MODELS.find((m) => m.id === capture.depthModel)?.description
          }}</template>
          A turned object always uses Depth Anything V2.
        </p>
      </div>

      <Da3PackPanel v-if="wantsDa3 && !da3.installed" />
    </section>

    <div class="footer">
      <button class="cta" @click="setup.finish">
        <Icon name="play" :size="16" />
        {{ setup.setupDone ? 'Done' : 'Start scanning' }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.setup {
  gap: var(--space-4);
}
/* The one action stays in view however long the choices run. */
.footer {
  position: sticky;
  bottom: 0;
  padding: var(--space-3) 0 var(--space-1);
  background: linear-gradient(to bottom, transparent, var(--surface-0) 30%);
}
.footer .cta {
  width: 100%;
}
.head {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.title {
  font-size: var(--text-lg);
}
.lede {
  font-size: var(--text-xs);
}
.block {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
h3 {
  font-size: var(--text-xs);
  font-weight: var(--weight-semibold);
  letter-spacing: var(--tracking-caps);
  text-transform: uppercase;
  color: var(--ink-lo);
}
.model {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border-radius: var(--r-md);
  background: var(--surface-1);
}
.small {
  font-size: var(--text-xs);
  line-height: 1.4;
}
.segmented {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  border: var(--stroke-1) solid var(--line);
  border-radius: var(--r-md);
  overflow: hidden;
}
.segmented button {
  padding: var(--space-2) var(--space-1);
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--ink-lo);
  font-size: var(--text-xs);
  cursor: pointer;
}
.segmented button + button {
  border-left: var(--stroke-1) solid var(--line);
}
.segmented button.active {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  color: var(--ink-hi);
  font-weight: var(--weight-semibold);
}
</style>
