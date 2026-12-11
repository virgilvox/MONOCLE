<script setup lang="ts" generic="T extends string">
/**
 * A vertical set of radio cards: an icon, a label, a line of description, and
 * an optional badge. One is chosen at a time; arrow keys move the choice, as a
 * radio group should.
 */
import Icon from './Icon.vue'
import type { IconName } from './icons/registry'

export interface Choice<Id extends string> {
  id: Id
  label: string
  description: string
  icon: IconName
  badge?: string
}

const props = defineProps<{
  choices: Choice<T>[]
  selected: T
  label: string
  disabled?: boolean
}>()

const emit = defineEmits<{ select: [id: T] }>()

function onKeydown(event: KeyboardEvent): void {
  const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : 0
  const back = event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0
  if (!step && !back) return
  event.preventDefault()
  const at = props.choices.findIndex((choice) => choice.id === props.selected)
  const next = props.choices[(at + step + back + props.choices.length) % props.choices.length]
  if (!next) return
  emit('select', next.id)
  const group = event.currentTarget as HTMLElement
  group.querySelector<HTMLButtonElement>(`[data-choice="${next.id}"]`)?.focus()
}
</script>

<template>
  <div class="choices" role="radiogroup" :aria-label="label" @keydown="onKeydown">
    <button
      v-for="choice in choices"
      :key="choice.id"
      type="button"
      role="radio"
      class="choice"
      :class="{ active: selected === choice.id }"
      :aria-checked="selected === choice.id"
      :tabindex="selected === choice.id ? 0 : -1"
      :data-choice="choice.id"
      :disabled="disabled"
      @click="emit('select', choice.id)"
    >
      <Icon :name="choice.icon" :size="18" class="glyph" />
      <span class="text">
        <span class="label">
          {{ choice.label }}
          <span v-if="choice.badge" class="badge">{{ choice.badge }}</span>
        </span>
        <span class="description faint">{{ choice.description }}</span>
      </span>
      <slot :name="`after-${choice.id}`" />
    </button>
  </div>
</template>

<style scoped>
.choices {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.choice {
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: start;
  gap: var(--space-3);
  padding: var(--space-3);
  border: var(--stroke-1) solid var(--line);
  border-radius: var(--r-md);
  background: transparent;
  color: var(--ink-lo);
  text-align: left;
  cursor: pointer;
}
.choice:hover:not(:disabled) {
  color: var(--ink);
  border-color: var(--line-strong, var(--line));
}
.choice.active {
  color: var(--ink);
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.choice:disabled {
  cursor: default;
  opacity: 0.6;
}
.glyph {
  margin-top: 1px;
}
.active .glyph {
  color: var(--accent);
}
.text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.label {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
}
.description {
  font-size: var(--text-xs);
  line-height: 1.4;
}
.badge {
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium, 500);
  padding: 1px 6px;
  border-radius: var(--r-full);
  border: var(--stroke-1) solid var(--line);
  color: var(--ink-lo);
}
</style>
