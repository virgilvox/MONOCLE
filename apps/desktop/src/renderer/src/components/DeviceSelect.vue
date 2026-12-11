<script setup lang="ts">
import type { CameraDevice } from '../composables/useCamera'
import Icon from './Icon.vue'

defineProps<{
  devices: CameraDevice[]
  activeDeviceId: string | null
  active: boolean
  error: string | null
}>()

const emit = defineEmits<{
  start: [deviceId: string | undefined]
  stop: []
  change: [deviceId: string]
}>()

function onChange(event: Event): void {
  emit('change', (event.target as HTMLSelectElement).value)
}
</script>

<template>
  <section class="panel">
    <h2>Camera</h2>
    <div class="stack">
      <div class="camera-row">
        <select
          :value="activeDeviceId ?? ''"
          :disabled="devices.length === 0"
          aria-label="Camera device"
          @change="onChange"
        >
          <option v-if="devices.length === 0" value="">No cameras detected</option>
          <!-- Before the first start no camera is chosen; the system default runs. -->
          <option v-else-if="!activeDeviceId" value="">Default camera</option>
          <option v-for="device in devices" :key="device.deviceId" :value="device.deviceId">
            {{ device.label }}
          </option>
        </select>
        <button
          v-if="!active"
          class="primary"
          aria-label="Start camera"
          @click="emit('start', activeDeviceId ?? undefined)"
        >
          <Icon name="camera" :size="15" />
          Start
        </button>
        <button v-else aria-label="Stop camera" @click="emit('stop')">
          <Icon name="camera" :size="15" />
          Stop
        </button>
      </div>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </div>
  </section>
</template>

<style scoped>
/* Device and its start button share one row to keep the capture step short. */
.camera-row {
  display: flex;
  gap: var(--space-2);
  align-items: center;
}
.camera-row select {
  flex: 1 1 auto;
  min-width: 0;
}
.camera-row button {
  flex: none;
}
.error {
  color: var(--danger);
  font-size: var(--text-xs);
}
</style>
