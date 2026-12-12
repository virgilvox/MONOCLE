<script setup lang="ts">
/**
 * Where a scan's camera positions may come from. By default only from sources
 * that need no tracking: the turntable's motor angle and the poses a phone app
 * such as Stray Scanner saves with its depth. Markerless tracking estimates
 * them from the depth itself and is off until the user turns it on
 * (docs/FUSION-PLAN.md, section 2).
 */
defineProps<{ markerless: boolean; locked: boolean }>()
const emit = defineEmits<{ markerless: [value: boolean] }>()

function onChange(event: Event): void {
  emit('markerless', (event.target as HTMLInputElement).checked)
}
</script>

<template>
  <section class="tracking stack">
    <label class="check">
      <input
        type="checkbox"
        :checked="markerless"
        :disabled="locked"
        aria-describedby="markerless-note"
        @change="onChange"
      />
      <span>Markerless tracking (experimental)</span>
    </label>
    <p id="markerless-note" class="faint note">
      Works out where a hand-held depth camera was from the depth itself, for recordings that saved
      no camera positions. Slower, and it can fail on plain or symmetric scenes. Recordings with
      positions (Stray Scanner, the turntable) use those either way.
    </p>
  </section>
</template>

<style scoped>
.tracking {
  gap: var(--space-2);
}
.check {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-xs);
}
.check input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
}
.note {
  font-size: var(--text-xs);
  margin: 0;
}
</style>
