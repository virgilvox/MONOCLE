<script setup lang="ts">
import type { CaptureMotion } from '@monoclejs/protocol'
import Icon from './Icon.vue'
import MotionChoice from './MotionChoice.vue'

defineProps<{
  scanning: boolean
  usesCamera: boolean
  cameraActive: boolean
  frameCount: number
  targetFrames: number
  /** Whether the live-reconstruction toggle applies to this preset. */
  canLive: boolean
  liveEnabled: boolean
  /** Whether this preset asks what moves. */
  usesMotion: boolean
  motion: CaptureMotion
  /** A turn-the-object scan is waiting for its empty-scene images. */
  needsEmptyScene: boolean
  capturingEmptyScene: boolean
}>()

const emit = defineEmits<{
  toggle: []
  capture: []
  captureEmptyScene: []
  skipEmptyScene: []
  'update:liveEnabled': [value: boolean]
  'update:motion': [value: CaptureMotion]
}>()
</script>

<template>
  <section class="panel">
    <h2>Capture</h2>
    <div class="stack">
      <template v-if="usesCamera">
        <MotionChoice
          v-if="usesMotion"
          :motion="motion"
          :locked="scanning"
          @update:motion="emit('update:motion', $event)"
        />
        <div class="counter">
          <span class="count">{{ frameCount }}</span>
          <span class="faint">
            good frames<template v-if="targetFrames > 0"> of {{ targetFrames }}</template>
          </span>
        </div>
        <label v-if="canLive" class="live-toggle">
          <input
            type="checkbox"
            :checked="liveEnabled"
            :disabled="scanning"
            @change="emit('update:liveEnabled', ($event.target as HTMLInputElement).checked)"
          />
          <span>Live reconstruct <span class="faint">(experimental)</span></span>
        </label>
        <p v-if="canLive" class="faint hint live-hint">
          Live reconstruct runs the engine for what moves, whatever depth model is selected.
        </p>
        <button class="primary big" :disabled="!cameraActive" @click="emit('toggle')">
          <Icon :name="scanning ? 'stop' : 'play'" :size="15" />
          {{ scanning ? 'Stop scan' : 'Start scan' }}
        </button>
        <template v-if="needsEmptyScene">
          <button
            class="primary big"
            :disabled="capturingEmptyScene"
            @click="emit('captureEmptyScene')"
          >
            <Icon name="empty-scene" :size="15" />
            {{ capturingEmptyScene ? 'Capturing empty scene' : 'Capture empty scene' }}
          </button>
          <p class="faint hint">
            Take the object away, leaving the turntable and camera exactly where they are. What
            differs from this picture is what gets scanned.
          </p>
          <button class="big" :disabled="capturingEmptyScene" @click="emit('skipEmptyScene')">
            <Icon name="skip" :size="15" />
            Skip, the object stays put
          </button>
          <p class="faint hint">
            Without the empty scene a model picks out the object, which is slower and may keep your
            hand or the turntable.
          </p>
        </template>
        <template v-else>
          <button v-if="scanning" class="big" @click="emit('capture')">
            <Icon name="focus-box" :size="15" />
            Capture this frame
          </button>
          <p v-if="!cameraActive" class="faint hint">Start the camera to capture.</p>
          <p v-else-if="scanning" class="faint hint">
            Sharp, well-spaced frames are kept automatically; use Capture this frame to force one.
          </p>
          <p v-else class="faint hint">Only sharp, well-spaced frames are kept.</p>
        </template>
      </template>
      <template v-else>
        <p class="faint hint">
          This preset needs no camera capture. Run Reconstruct to generate the test mesh.
        </p>
      </template>
    </div>
  </section>
</template>

<style scoped>
.counter {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
}
.count {
  font-family: var(--font-mono);
  font-size: var(--text-3xl);
  font-weight: var(--weight-bold);
  font-variant-numeric: tabular-nums;
  color: var(--ink-hi);
}
.big {
  width: 100%;
  padding: var(--space-3);
  font-weight: var(--weight-semibold);
}
.live-toggle {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-xs);
}
.live-toggle input {
  width: 15px;
  height: 15px;
  accent-color: var(--accent);
}
.hint {
  font-size: var(--text-xs);
}
.live-hint {
  margin-top: calc(-1 * var(--space-2));
  font-size: var(--text-2xs);
}
</style>
