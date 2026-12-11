<script setup lang="ts">
/**
 * Calibrating the Ciclop for laser scans: with the printed pattern (the
 * Horus method: camera, platform and both lasers), or with the lasers'
 * lines on the empty platform (lasers only, from a stock Ciclop's layout).
 */
import { computed, ref } from 'vue'
import CiclopRunProgress from './CiclopRunProgress.vue'
import Disclosure from '../Disclosure.vue'
import Icon from '../Icon.vue'
import Segmented from '../Segmented.vue'
import { injectCiclopRun } from '../../composables/useCiclopRun'
import { patternProblem } from '../../lib/ciclop/settings'
import { useCaptureStore } from '../../stores/capture'
import { useCiclopStore } from '../../stores/ciclop'

const props = defineProps<{ cameraActive: boolean }>()

const ciclop = useCiclopStore()
const capture = useCaptureStore()
const run = injectCiclopRun()

type Method = 'pattern' | 'platform'
const method = ref<Method>('pattern')
const METHOD_OPTIONS: { value: Method; label: string }[] = [
  { value: 'pattern', label: 'Printed pattern' },
  { value: 'platform', label: 'Empty platform' },
]

const calibrating = computed(
  () => run.running.value === 'calibrate-pattern' || run.running.value === 'calibrate-platform',
)
const problem = computed(() =>
  method.value === 'pattern' ? patternProblem(ciclop.settings.pattern) : null,
)
const blocked = computed(
  () =>
    !ciclop.connected ||
    !props.cameraActive ||
    run.running.value !== null ||
    capture.scanning ||
    problem.value !== null,
)
const calibrationError = computed(() =>
  run.lastKind.value?.startsWith('calibrate') && !calibrating.value ? run.error.value : null,
)

const summary = computed(() => {
  const cal = ciclop.settings.calibration
  if (ciclop.calibrationStale) {
    return `Calibrated with the camera turned ${ciclop.settings.calibrationRotation} degrees; it is turned ${ciclop.settings.rotation} now. Calibrate again, or turn it back.`
  }
  if (!cal || cal.source === 'nominal') {
    return "Not calibrated. Laser scans use a stock Ciclop's measurements, so shapes are approximate."
  }
  const when = ciclop.settings.calibratedAt
    ? new Date(ciclop.settings.calibratedAt).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
      })
    : null
  const how = cal.source === 'chessboard' ? 'with the pattern' : 'on the empty platform'
  return `Calibrated ${how}${when ? ` on ${when}` : ''}.`
})

const report = computed(
  () => run.calibrationReport.value ?? ciclop.settings.calibration?.report ?? null,
)
const reportLines = computed(() => {
  const r = report.value
  if (!r || ciclop.settings.calibration?.source === 'nominal') return []
  const lines: string[] = []
  if (r.poses !== undefined) lines.push(`Pattern seen in ${r.poses} of ${r.images} views.`)
  r.lasers?.forEach((laser, i) => {
    const name = i === 0 ? 'Left laser' : 'Right laser'
    lines.push(
      laser.rms === null
        ? `${name}: not seen.`
        : `${name}: ${laser.points} points, within ${laser.rms.toFixed(2)} mm of its plane.`,
    )
  })
  return lines
})

async function calibrate(): Promise<void> {
  if (method.value === 'pattern') await run.calibrateWithPattern()
  else await run.calibrateOnEmptyPlatform()
}

function setPattern(key: 'columns' | 'rows' | 'square' | 'originHeight', event: Event): void {
  const raw = (event.target as HTMLInputElement).value.trim()
  // An emptied field is not 0: keep the last number.
  const value = raw === '' ? NaN : Number(raw)
  if (Number.isFinite(value)) ciclop.settings.pattern[key] = value
}
</script>

<template>
  <Disclosure title="Calibration" icon="calibrate" :default-open="!ciclop.calibrated">
    <p class="small" :class="ciclop.calibrated ? 'muted' : 'warn'">{{ summary }}</p>
    <ul v-if="reportLines.length || report?.warnings?.length" class="report small">
      <li v-for="line in reportLines" :key="line">{{ line }}</li>
      <li v-for="warning in report?.warnings ?? []" :key="warning" class="warn">{{ warning }}</li>
    </ul>

    <Segmented
      label="Calibration method"
      :options="METHOD_OPTIONS"
      :model-value="method"
      :disabled="calibrating"
      @update:model-value="method = $event"
    />

    <template v-if="method === 'pattern'">
      <p class="faint small">
        Stand the printed chessboard on the platform, upright and facing the camera. The turntable
        sweeps it from one side to the other, about three minutes.
      </p>
      <div class="pattern">
        <label>
          <span class="faint small">Corners across</span>
          <input
            type="number"
            min="3"
            max="30"
            :value="ciclop.settings.pattern.columns"
            :disabled="calibrating"
            @change="setPattern('columns', $event)"
          />
        </label>
        <label>
          <span class="faint small">Corners down</span>
          <input
            type="number"
            min="3"
            max="30"
            :value="ciclop.settings.pattern.rows"
            :disabled="calibrating"
            @change="setPattern('rows', $event)"
          />
        </label>
        <label>
          <span class="faint small">Square, mm</span>
          <input
            type="number"
            min="1"
            step="0.1"
            :value="ciclop.settings.pattern.square"
            :disabled="calibrating"
            @change="setPattern('square', $event)"
          />
        </label>
        <label title="How high the bottom row of inner corners sits above the platform">
          <span class="faint small">Bottom corners up, mm</span>
          <input
            type="number"
            min="0"
            step="0.5"
            :value="ciclop.settings.pattern.originHeight"
            :disabled="calibrating"
            @change="setPattern('originHeight', $event)"
          />
        </label>
      </div>
    </template>
    <p v-else class="faint small">
      Clear the platform and dim the room. The lasers' lines across the bare turntable fix their
      planes; the camera and platform keep a stock Ciclop's measurements.
    </p>

    <p v-if="problem" class="warn small">{{ problem }}</p>
    <CiclopRunProgress v-if="calibrating" />
    <button v-else class="primary" :disabled="blocked" @click="calibrate">
      <Icon name="calibrate" :size="14" />
      Calibrate
    </button>
    <p v-if="calibrationError" class="error small" role="alert">
      {{ calibrationError }}
    </p>
    <button
      v-if="ciclop.calibrated && !calibrating"
      class="quiet"
      @click="ciclop.setCalibration(null)"
    >
      Forget this calibration
    </button>
  </Disclosure>
</template>

<style scoped>
.small {
  font-size: var(--text-xs);
  line-height: 1.4;
}
.warn {
  color: var(--warn);
}
.error {
  color: var(--danger);
}
.report {
  margin: 0;
  padding-left: var(--space-4);
  color: var(--ink);
}
.pattern {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-2);
}
.pattern label {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.pattern input {
  width: 100%;
}
.quiet {
  align-self: center;
}
</style>
