/**
 * The scan workflow as the steps the sidebar shows one at a time: Scan
 * (camera, what moves, capture or import) and Result (reconstruct, review,
 * save). Settings are not a step: the defaults work, so they sit behind the
 * header's Settings button instead of in the path. Pure, so the rules are
 * testable without a store or a DOM.
 */

export type StepKey = 'capture' | 'result'

export type StepState = 'done' | 'active' | 'upcoming'

/** What the workflow needs to know about the scan in progress. */
export interface WorkflowFacts {
  /** The preset captures from the camera (everything but the synthetic test). */
  usesCamera: boolean
  scanning: boolean
  frameCount: number
  reconstructing: boolean
  hasResult: boolean
  /** The last reconstruction failed; its message is on the Result step. */
  hasError?: boolean
}

/** The steps a preset goes through. A preset without the camera has no
 * capture step. */
export function stepsFor(usesCamera: boolean): StepKey[] {
  return usesCamera ? ['capture', 'result'] : ['result']
}

/**
 * Where the work is now. A camera preset starts on Capture. A scan in
 * progress stays there whatever else happened, since its controls are there;
 * a reconstruction, its result, or its failure moves to Result. A failure
 * used to fall back to Capture, where its message is not shown, so a failed
 * run looked like one that ended with nothing.
 */
export function currentStep(facts: WorkflowFacts): StepKey {
  if (facts.scanning && facts.usesCamera) return 'capture'
  if (facts.reconstructing || facts.hasResult || facts.hasError) return 'result'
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
