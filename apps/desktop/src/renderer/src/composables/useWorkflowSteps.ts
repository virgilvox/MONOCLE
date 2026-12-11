/**
 * The sidebar's current step. It follows the work (lib/workflow.ts) but the
 * user can open another step from the stepper; that choice holds until the
 * work moves to a new step, so starting a reconstruction always shows it.
 */

import { computed, ref, watch } from 'vue'
import type { Step } from '../components/WorkflowStepper.vue'
import type { IconName } from '../components/icons/registry'
import { currentStep, stepStates, stepsFor, type StepKey } from '../lib/workflow'
import { useCaptureStore } from '../stores/capture'

const STEP_META: Record<StepKey, { label: string; icon: IconName }> = {
  capture: { label: 'Scan', icon: 'focus-box' },
  result: { label: 'Result', icon: 'wireframe' },
}

export function useWorkflowSteps() {
  const capture = useCaptureStore()
  const chosen = ref<StepKey | null>(null)

  const current = computed(() =>
    currentStep({
      usesCamera: capture.usesCamera,
      scanning: capture.scanning,
      frameCount: capture.frameCount,
      reconstructing: capture.reconstructing,
      hasResult: capture.result !== null,
      hasError: capture.reconstructError !== null,
    }),
  )
  const steps = computed(() => stepsFor(capture.usesCamera))
  // A step the user opened stays open until the work moves on.
  watch(current, () => (chosen.value = null))
  watch(steps, (keys) => {
    if (chosen.value && !keys.includes(chosen.value)) chosen.value = null
  })

  const shownStep = computed<StepKey>(() => chosen.value ?? current.value)

  const workflowSteps = computed<Step[]>(() => {
    const states = stepStates(steps.value, current.value)
    return steps.value.map((key) => ({ key, ...STEP_META[key], state: states[key] }))
  })

  function showStep(key: string): void {
    if (steps.value.includes(key as StepKey)) chosen.value = key as StepKey
  }

  return { workflowSteps, shownStep, showStep }
}
