<script setup lang="ts">
/**
 * What to do right now, over the camera while a scan runs: one line of
 * guidance, how far the capture has got, and a hint for the next move. It
 * sits along the bottom edge so the object in the middle of the frame and the
 * top of the frame stay visible.
 */
import type { CaptureMotion } from '@monoclejs/protocol'
import { computed } from 'vue'
import StatusIndicator, { type Status } from './StatusIndicator.vue'
import type { GateReason } from '../composables/useKeyframeGate'
import {
  coverageHint as hintFor,
  EMPTY_SCENE_GUIDANCE,
  gateGuidance,
  PLACEMENT_GUIDANCE,
} from '../lib/captureGuidance'
import type { CaptureStrategy } from '../lib/presets'

const props = defineProps<{
  scanning: boolean
  strategy: CaptureStrategy
  staged: number
  target: number
  reason: GateReason
  motion: CaptureMotion
  /** A turn-the-object scan is waiting for its empty-scene images. */
  needsEmptyScene: boolean
  /** The empty scene is in; the user is putting the object back. */
  needsPlacement: boolean
}>()

const setupPhase = computed(() => props.needsEmptyScene || props.needsPlacement)

const coverage = computed(() => {
  if (props.target <= 0) return 0
  return Math.min(props.staged / props.target, 1)
})

const guidance = computed(() => {
  if (props.needsEmptyScene) return EMPTY_SCENE_GUIDANCE
  if (props.needsPlacement) return PLACEMENT_GUIDANCE
  return gateGuidance(props.reason, props.motion)
})

const hint = computed(() =>
  setupPhase.value
    ? 'Keep the camera where it is'
    : hintFor(props.strategy, props.motion, props.staged, props.target),
)

// Guidance tone maps to a distinct status shape so it never depends on color.
const guidanceState = computed<Status>(
  () => ({ good: 'ok', warn: 'warn', wait: 'idle' })[guidance.value.tone] as Status,
)
</script>

<template>
  <div v-if="scanning" class="hud" :class="guidance.tone" aria-live="polite">
    <div class="lines">
      <span class="guidance">
        <StatusIndicator :state="guidanceState" :label="guidance.text" />
        {{ guidance.text }}
      </span>
      <span class="hint">{{ hint }}</span>
    </div>
    <div v-if="!setupPhase && strategy !== 'single'" class="progress">
      <span class="frames numeric">
        {{ staged }}<span v-if="target > 0 && staged < target" class="of"> / {{ target }}</span>
      </span>
      <div class="track" aria-hidden="true">
        <div class="fill" :style="{ width: `${Math.round(coverage * 100)}%` }"></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hud {
  position: absolute;
  left: 50%;
  bottom: var(--space-4);
  transform: translateX(-50%);
  width: min(560px, calc(100% - 2 * var(--space-4)));
  display: flex;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-2) var(--space-4);
  border-radius: var(--r-lg);
  border: var(--stroke-1) solid var(--line-strong);
  background: color-mix(in srgb, var(--surface-0) 86%, transparent);
  box-shadow: var(--elevation-2);
  backdrop-filter: blur(10px);
  pointer-events: none;
  z-index: 2;
}
.hud.good {
  border-color: var(--ok-line);
}
.hud.warn {
  border-color: var(--warn-line);
}
.lines {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.guidance {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
  font-weight: var(--weight-semibold);
  color: var(--ink-hi);
}
.hud.good .guidance {
  color: var(--ok);
}
.hud.warn .guidance {
  color: var(--warn);
}
.hint {
  font-size: var(--text-xs);
  color: var(--ink);
}
.progress {
  flex: none;
  width: 96px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: var(--space-1);
}
.frames {
  font-size: var(--text-md);
  font-weight: var(--weight-bold);
  color: var(--ink-hi);
}
.of {
  color: var(--ink-lo);
  font-weight: var(--weight-normal);
}
.track {
  width: 100%;
  height: 4px;
  border-radius: var(--r-full);
  background: var(--surface-2);
  overflow: hidden;
}
.fill {
  height: 100%;
  background: var(--accent);
  transition: width var(--dur) var(--ease);
}
</style>
