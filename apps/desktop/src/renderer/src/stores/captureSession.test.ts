import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCaptureSession } from './captureSession'

// The session slice owns the main-process session ids. A session it replaces
// can never be rebuilt, so it must be discarded rather than left in temp.

describe('capture session slice', () => {
  let ids: string[]
  const discard = vi.fn(async (_id: string) => {})

  beforeEach(() => {
    ids = ['/tmp/a', '/tmp/b']
    discard.mockClear()
    ;(globalThis as unknown as { window: unknown }).window = {
      api: { session: { begin: vi.fn(async () => ids.shift()), discard } },
    }
  })

  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window
  })

  it('opens a session and frees the one it replaces', async () => {
    const session = useCaptureSession()
    await session.openSession()
    expect(session.sessionId.value).toBe('/tmp/a')
    expect(session.scanning.value).toBe(true)
    expect(discard).not.toHaveBeenCalled()

    await session.openSession()
    expect(session.sessionId.value).toBe('/tmp/b')
    expect(discard).toHaveBeenCalledWith('/tmp/a')
  })

  it('adopts an imported session and frees the one it replaces', async () => {
    const session = useCaptureSession()
    await session.openSession()
    session.adoptSession('/tmp/import')
    expect(session.sessionId.value).toBe('/tmp/import')
    expect(discard).toHaveBeenCalledWith('/tmp/a')
  })

  it('starts the counts and empty-scene steps over on reset', async () => {
    const session = useCaptureSession()
    session.resetCapture('object')
    await session.openSession()
    session.skipEmptyScene()
    expect(session.needsEmptyScene.value).toBe(false)

    session.resetCapture('object', 7)
    expect(session.frameCount.value).toBe(7)
    expect(session.hasCapture.value).toBe(true)
    expect(session.needsEmptyScene.value).toBe(true)
  })
})
