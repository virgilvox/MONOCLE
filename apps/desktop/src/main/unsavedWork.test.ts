import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({ choice: 0, quitListeners: [] as ((e: unknown) => void)[] }))

vi.mock('electron', () => ({
  app: { on: (_name: string, fn: (e: unknown) => void) => hoisted.quitListeners.push(fn) },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showMessageBoxSync: vi.fn(() => hoisted.choice) },
}))

import { guardQuit, hasUnsavedWork, setUnsavedWork } from './unsavedWork'

describe('unsaved work guard', () => {
  beforeEach(() => {
    setUnsavedWork(false)
    hoisted.quitListeners.length = 0
    guardQuit()
  })

  const quit = () => {
    const event = { preventDefault: vi.fn() }
    for (const listener of hoisted.quitListeners) listener(event)
    return event.preventDefault
  }

  it('quits without asking when nothing is unsaved', () => {
    expect(quit()).not.toHaveBeenCalled()
  })

  it('stops the quit when the user keeps the scan', () => {
    setUnsavedWork(true)
    hoisted.choice = 0
    expect(quit()).toHaveBeenCalled()
    expect(hasUnsavedWork()).toBe(true)
  })

  it('lets the quit through, once, when the user discards the scan', () => {
    setUnsavedWork(true)
    hoisted.choice = 1
    expect(quit()).not.toHaveBeenCalled()
    expect(hasUnsavedWork()).toBe(false)
    // A new scan reported later is guarded again.
    setUnsavedWork(false)
    setUnsavedWork(true)
    expect(hasUnsavedWork()).toBe(true)
  })
})
