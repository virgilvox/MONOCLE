import { describe, expect, it } from 'vitest'
import { currentStep, stepStates, stepsFor, type WorkflowFacts } from './workflow'

const idle: WorkflowFacts = {
  usesCamera: true,
  scanning: false,
  frameCount: 0,
  reconstructing: false,
  hasResult: false,
}

describe('workflow', () => {
  it('has a capture step only for presets that use the camera', () => {
    expect(stepsFor(true)).toEqual(['capture', 'result'])
    expect(stepsFor(false)).toEqual(['result'])
  })

  it('opens a camera preset on capture', () => {
    expect(currentStep(idle)).toBe('capture')
    expect(currentStep({ ...idle, scanning: true, frameCount: 12 })).toBe('capture')
  })

  it('moves to the result once a reconstruction starts or finishes', () => {
    expect(currentStep({ ...idle, frameCount: 30, reconstructing: true })).toBe('result')
    expect(currentStep({ ...idle, hasResult: true })).toBe('result')
  })

  it('stays on the result step after a failed run, where its message is shown', () => {
    expect(currentStep({ ...idle, frameCount: 30, hasError: true })).toBe('result')
    // A scan in progress keeps its controls on screen, even with an old error.
    expect(currentStep({ ...idle, scanning: true, hasError: true })).toBe('capture')
  })

  it('sends a preset without the camera straight to the result step', () => {
    expect(currentStep({ ...idle, usesCamera: false })).toBe('result')
  })

  it('marks steps before the current one done', () => {
    expect(stepStates(stepsFor(true), 'capture')).toEqual({
      capture: 'active',
      result: 'upcoming',
    })
    expect(stepStates(stepsFor(true), 'result')).toEqual({ capture: 'done', result: 'active' })
  })
})
