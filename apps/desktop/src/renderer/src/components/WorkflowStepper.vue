<script setup lang="ts">
/**
 * The scan workflow as a row of steps that is also the sidebar's navigation:
 * the shown step's controls are the only ones on screen. Completed steps carry
 * a check and the step where the work is wears the accent, so the row reads
 * as progress as well as navigation. It is a nav of buttons, not tabs: there
 * are no tab panels, and aria-current marks the step on screen.
 */
import Icon from './Icon.vue'
import type { IconName } from './icons/registry'

export type StepState = 'done' | 'active' | 'upcoming'

export interface Step {
  key: string
  label: string
  icon: IconName
  state: StepState
}

defineProps<{ steps: Step[]; shown: string }>()
const emit = defineEmits<{ show: [key: string] }>()

// Read out with each step, since the check and accent are only visual.
const STATE_LABEL: Record<StepState, string> = {
  done: 'done',
  active: 'in progress',
  upcoming: 'not started',
}
</script>

<template>
  <nav class="stepper" aria-label="Scan workflow">
    <button
      v-for="(step, index) in steps"
      :key="step.key"
      type="button"
      class="step"
      :class="[`is-${step.state}`, { 'is-shown': step.key === shown }]"
      :aria-current="step.key === shown ? 'step' : undefined"
      :aria-label="`${step.label}, ${STATE_LABEL[step.state]}`"
      @click="emit('show', step.key)"
    >
      <span class="node" aria-hidden="true">
        <Icon v-if="step.state === 'done'" name="check" :size="12" :stroke-width="2.4" />
        <Icon v-else :name="step.icon" :size="13" />
      </span>
      <span class="label"
        ><span class="index numeric">{{ index + 1 }}</span
        >{{ step.label }}</span
      >
    </button>
  </nav>
</template>

<style scoped>
.stepper {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: var(--space-1);
  padding: var(--space-1);
  border: var(--stroke-1) solid var(--line);
  border-radius: var(--r-md);
  background: var(--surface-0);
}
.step {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-2);
  border: var(--stroke-1) solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--ink-lo);
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
}
.step:hover {
  color: var(--ink);
  background: var(--surface-1);
}
.step:focus-visible {
  outline: var(--stroke-2) solid var(--accent);
  outline-offset: 1px;
}
.step.is-shown {
  color: var(--ink-hi);
  background: var(--surface-2);
  border-color: var(--line-strong);
}
.node {
  flex: none;
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: var(--r-full);
  border: var(--stroke-2) solid var(--line-strong);
  background: var(--surface-1);
  color: var(--ink-lo);
}
.is-done .node {
  border-color: var(--ok-line);
  color: var(--ok);
}
.is-active .node {
  border-color: var(--accent);
  color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-tint);
}
.label {
  font-weight: var(--weight-medium);
  white-space: nowrap;
}
.index {
  margin-right: var(--space-1);
  color: var(--ink-lo);
}
</style>
