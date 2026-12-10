<script setup lang="ts">
/**
 * The three phases of a turned-object scan, so the user sees where they are
 * and what comes next instead of meeting each step as a surprise.
 */
import Icon from './Icon.vue'

export type ScanPhase = 'empty' | 'place' | 'turn'

const props = defineProps<{ phase: ScanPhase }>()

const PHASES: { id: ScanPhase; label: string }[] = [
  { id: 'empty', label: 'Take the object out of view' },
  { id: 'place', label: 'Put it back' },
  { id: 'turn', label: 'Turn it slowly, a full circle' },
]

function state(id: ScanPhase): 'done' | 'now' | 'next' {
  const at = PHASES.findIndex((p) => p.id === props.phase)
  const index = PHASES.findIndex((p) => p.id === id)
  return index < at ? 'done' : index === at ? 'now' : 'next'
}
</script>

<template>
  <ol class="phases">
    <li
      v-for="(p, index) in PHASES"
      :key="p.id"
      :class="state(p.id)"
      :aria-current="state(p.id) === 'now' ? 'step' : undefined"
    >
      <span class="mark" aria-hidden="true">
        <Icon v-if="state(p.id) === 'done'" name="check" :size="11" :stroke-width="2.6" />
        <template v-else>{{ index + 1 }}</template>
      </span>
      {{ p.label }}
    </li>
  </ol>
</template>

<style scoped>
.phases {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
li {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-xs);
  color: var(--ink-lo);
}
li.now {
  color: var(--ink-hi);
  font-weight: var(--weight-semibold);
}
li.done {
  color: var(--ink);
}
.mark {
  flex: none;
  width: 20px;
  height: 20px;
  display: grid;
  place-items: center;
  border-radius: var(--r-full);
  border: var(--stroke-1) solid var(--line-strong);
  font-size: var(--text-2xs);
  font-variant-numeric: tabular-nums;
}
li.now .mark {
  border-color: var(--accent);
  color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-tint);
}
li.done .mark {
  border-color: var(--ok-line);
  color: var(--ok);
}
</style>
