/**
 * The scan workflow as three steps the sidebar shows one at a time: Setup
 * (preset and settings), Capture (camera, what moves, scan or import), and
 * Result (reconstruct, review, save). Pure, so the rules are testable
 * without a store or a DOM.
 */

export type StepKey = 'setup' | 'capture' | 'result'

export type StepState = 'done' | 'active' | 'upcoming'

/** What the workflow needs to know about the scan in progress. */
export interface WorkflowFacts {
  /** The preset captures from the camera (everything but the synthetic test). */
  usesCamera: boolean
  scanning: boolean
  frameCount: number
  reconstructing: boolean
  hasResult: boolean
}

/** The steps a preset goes through. A preset without the camera has no
 * capture step. */
export function stepsFor(usesCamera: boolean): StepKey[] {
  return usesCamera ? ['setup', 'capture', 'result'] : ['setup', 'result']
}

/**
 * Where the work is now. A camera preset starts on Capture: its defaults
 * are usable, so Setup is a place to change them, not a gate. A scan in
 * progress stays on Capture; a reconstruction or its result moves to Result.
 */
export function currentStep(facts: WorkflowFacts): StepKey {
  if (facts.reconstructing || facts.hasResult) return 'result'
  if (facts.usesCamera) return 'capture'
  return 'result'
}

/** Each step's state for the stepper: before the current one is done. */
export function stepStates(steps: StepKey[], current: StepKey): Record<StepKey, StepState> {
  const at = steps.indexOf(current)
  const states = {} as Record<StepKey, StepState>
  steps.forEach((step, index) => {
    states[step] = index < at ? 'done' : index === at ? 'active' : 'upcoming'
  })
  return states
}
