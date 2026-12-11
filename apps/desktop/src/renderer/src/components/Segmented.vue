<script setup lang="ts" generic="T extends string | number">
/**
 * A row of mutually exclusive options, as one radio group: arrow keys move
 * the choice, like the native control it stands in for.
 */
const props = defineProps<{
  options: readonly { value: T; label: string; title?: string }[]
  modelValue: T
  label: string
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: T] }>()

function onKeydown(event: KeyboardEvent): void {
  const step =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0
  if (step === 0 || props.disabled) return
  event.preventDefault()
  const index = props.options.findIndex((o) => o.value === props.modelValue)
  const next = props.options[(index + step + props.options.length) % props.options.length]!
  emit('update:modelValue', next.value)
  const buttons = (event.currentTarget as HTMLElement).querySelectorAll('button')
  buttons[props.options.indexOf(next)]?.focus()
}
</script>

<template>
  <div
    class="segmented"
    role="radiogroup"
    :aria-label="label"
    :style="{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }"
    @keydown="onKeydown"
  >
    <button
      v-for="option in options"
      :key="String(option.value)"
      type="button"
      role="radio"
      :aria-checked="modelValue === option.value"
      :tabindex="modelValue === option.value ? 0 : -1"
      :class="{ active: modelValue === option.value }"
      :title="option.title"
      :disabled="disabled"
      @click="emit('update:modelValue', option.value)"
    >
      {{ option.label }}
    </button>
  </div>
</template>

<style scoped>
.segmented {
  display: grid;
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
.segmented button:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}
</style>
