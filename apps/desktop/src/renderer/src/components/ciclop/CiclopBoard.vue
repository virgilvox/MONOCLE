<script setup lang="ts">
/**
 * The Ciclop board: connect over USB, see and move the turntable, test the
 * lasers, and say how the camera is mounted.
 */
import { computed } from 'vue'
import Icon from '../Icon.vue'
import Segmented from '../Segmented.vue'
import { injectCiclopRun } from '../../composables/useCiclopRun'
import type { Rotation } from '../../lib/frameRotation'
import type { LaserIndex } from '../../lib/ciclop/protocol'
import { useCiclopStore } from '../../stores/ciclop'
import { useSetupStore } from '../../stores/setup'

const ciclop = useCiclopStore()
const setup = useSetupStore()
// A depth camera has no use for the lasers or the webcam's mounting.
const depthMode = computed(() => setup.activeCiclopMode === 'depth')
const run = injectCiclopRun()
// A software board, to try the flow without hardware: in development builds,
// or anywhere with localStorage['monocle.ciclop.simulate'] set to '1'.
const canSimulate = import.meta.env.DEV || simulationAllowed()

function simulationAllowed(): boolean {
  try {
    return window.localStorage.getItem('monocle.ciclop.simulate') === '1'
  } catch {
    return false
  }
}

const locked = computed(() => run.running.value !== null || ciclop.busy)
const statusText = computed(() => {
  if (ciclop.status === 'connecting') return 'Connecting'
  if (ciclop.status === 'disconnected') return 'Not connected'
  const board = ciclop.simulated ? 'Simulated board' : 'Connected'
  return `${board}, Horus ${ciclop.firmware}`
})

const MOUNTINGS: { value: Rotation; label: string; title: string }[] = [
  { value: 90, label: 'On its side', title: 'As on a Ciclop: the image is turned upright' },
  { value: 0, label: 'Upright', title: 'The image is used as the camera gives it' },
  { value: 270, label: 'Other side', title: 'On its side the other way round' },
]
const LASERS: { index: LaserIndex; label: string }[] = [
  { index: 0, label: 'Left laser' },
  { index: 1, label: 'Right laser' },
]
</script>

<template>
  <section class="panel">
    <h2>Scanner</h2>
    <div class="stack">
      <div class="status-row">
        <span class="dot" :class="ciclop.status" aria-hidden="true"></span>
        <span class="status-text">{{ statusText }}</span>
        <button
          v-if="ciclop.status !== 'connected'"
          class="primary"
          :disabled="ciclop.status === 'connecting'"
          @click="ciclop.connect"
        >
          <Icon name="usb" :size="14" />
          Connect
        </button>
        <button v-else class="quiet" :disabled="locked" @click="ciclop.disconnect">
          <Icon name="unplug" :size="14" />
          Disconnect
        </button>
      </div>

      <div v-if="ciclop.portChoices" class="ports" role="group" aria-label="Scanner port">
        <p class="small">More than one port could be the scanner. Which one is it?</p>
        <button
          v-for="port in ciclop.portChoices"
          :key="port.portId"
          class="port"
          @click="ciclop.choosePort(port.portId)"
        >
          <Icon name="usb" :size="14" />
          {{ port.label }}
        </button>
        <button class="quiet" @click="ciclop.choosePort(null)">Cancel</button>
      </div>

      <template v-if="ciclop.connected">
        <div class="controls">
          <span class="angle" title="Turntable angle since the last run started">
            <Icon name="turntable" :size="16" />
            <span class="numeric">{{ ciclop.position.toFixed(1) }}°</span>
          </span>
          <div class="jog">
            <button
              :disabled="locked"
              aria-label="Turn back 10 degrees"
              title="Turn back 10 degrees"
              @click="ciclop.jog(-10)"
            >
              <Icon name="turn-back" :size="14" />
              10°
            </button>
            <button
              :disabled="locked"
              aria-label="Turn on 10 degrees"
              title="Turn on 10 degrees"
              @click="ciclop.jog(10)"
            >
              <Icon name="turn-on" :size="14" />
              10°
            </button>
          </div>
        </div>
        <div v-if="!depthMode" class="lasers">
          <button
            v-for="laser in LASERS"
            :key="laser.index"
            :aria-pressed="ciclop.lasers[laser.index]"
            :class="{ on: ciclop.lasers[laser.index] }"
            :disabled="locked"
            @click="ciclop.toggleLaser(laser.index)"
          >
            <Icon name="laser" :size="14" />
            {{ laser.label }}
          </button>
        </div>
      </template>

      <div v-if="!depthMode" class="field">
        <span class="small faint">Camera mounting</span>
        <Segmented
          label="Camera mounting"
          :options="MOUNTINGS"
          :model-value="ciclop.settings.rotation"
          :disabled="locked"
          @update:model-value="ciclop.settings.rotation = $event"
        />
      </div>

      <p v-if="ciclop.error" class="error small" role="alert">{{ ciclop.error }}</p>
      <p v-else-if="ciclop.status === 'disconnected'" class="faint small">
        Plug the scanner's board in by USB and power it on. Its camera is a separate USB device:
        pick it under Camera.
      </p>
      <button
        v-if="canSimulate && ciclop.status === 'disconnected'"
        class="quiet"
        @click="ciclop.connectSimulated"
      >
        Simulate a board
      </button>
    </div>
  </section>
</template>

<style scoped>
.status-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.status-text {
  flex: 1;
  font-size: var(--text-sm);
  color: var(--ink);
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ink-lo);
}
.dot.connecting {
  background: var(--warn);
}
.dot.connected {
  background: var(--ok);
}
.ports {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border-radius: var(--r-md);
  background: var(--surface-1);
}
.port {
  justify-content: flex-start;
}
.controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.angle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--ink-hi);
  font-size: var(--text-lg);
}
.jog,
.lasers {
  display: flex;
  gap: var(--space-2);
}
.lasers button {
  flex: 1;
}
.lasers button.on {
  border-color: var(--danger-line);
  color: var(--ink-hi);
  background: var(--danger-tint);
}
.field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.small {
  font-size: var(--text-xs);
  line-height: 1.4;
}
.error {
  color: var(--danger);
}
</style>
