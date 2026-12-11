import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isStagedKind, SessionManager } from './session'

describe('SessionManager', () => {
  it('stages two concurrent frames as distinct files with distinct counts', async () => {
    const sessions = new SessionManager()
    const { sessionId, framesDir } = await sessions.createSession()

    // Fire both stageFrame calls before awaiting either, so the second starts
    // while the first is still mid-write. The pre-await index reservation must
    // hand each a different slot.
    const [countA, countB] = await Promise.all([
      sessions.stageFrame(sessionId, new Uint8Array([1])),
      sessions.stageFrame(sessionId, new Uint8Array([2])),
    ])

    expect(countA).not.toBe(countB)
    expect(new Set([countA, countB])).toEqual(new Set([1, 2]))

    const written = readdirSync(framesDir).sort()
    expect(written).toEqual(['frame_00000.png', 'frame_00001.png'])

    sessions.cleanupAll()
  })

  it('numbers empty-scene images apart from frames', async () => {
    const sessions = new SessionManager()
    const { sessionId, framesDir } = await sessions.createSession()

    expect(await sessions.stageFrame(sessionId, new Uint8Array([1]), 'background')).toBe(1)
    expect(await sessions.stageFrame(sessionId, new Uint8Array([2]), 'background')).toBe(2)
    expect(await sessions.stageFrame(sessionId, new Uint8Array([3]))).toBe(1)

    expect(readdirSync(framesDir).sort()).toEqual([
      'background_00000.png',
      'background_00001.png',
      'frame_00000.png',
    ])
    sessions.cleanupAll()
  })

  it("names a Ciclop scan's laser data, calibration images, and intrinsics", async () => {
    const sessions = new SessionManager()
    const { sessionId, framesDir } = await sessions.createSession()

    await sessions.stageFrame(sessionId, new Uint8Array([1]), 'laser')
    await sessions.stageFrame(sessionId, new Uint8Array([2]), 'calibration')
    // Intrinsics are one file: staging again replaces it.
    await sessions.stageFrame(sessionId, new Uint8Array([3]), 'intrinsics')
    await sessions.stageFrame(sessionId, new Uint8Array([4]), 'intrinsics')
    await sessions.stageFrame(sessionId, new Uint8Array([5]), 'turntable')
    await sessions.stageFrame(sessionId, new Uint8Array([6]), 'turntable')

    expect(readdirSync(framesDir).sort()).toEqual([
      'calibration_00000.png',
      'intrinsics.json',
      'laser_00000.json',
      'turntable.json',
    ])
    sessions.cleanupAll()
  })

  it('accepts only the known staged kinds from the renderer', () => {
    expect(isStagedKind('frame')).toBe(true)
    expect(isStagedKind('background')).toBe(true)
    expect(isStagedKind('laser')).toBe(true)
    expect(isStagedKind('../frame')).toBe(false)
    expect(isStagedKind('toString')).toBe(false)
    expect(isStagedKind(undefined)).toBe(false)
  })

  it('gives each session a cache folder inside its root, so it is deleted with it', async () => {
    const sessions = new SessionManager()
    const { sessionId, cacheDir } = await sessions.createSession()
    expect(cacheDir).toBe(join(sessionId, 'cache'))
    expect(sessions.resolve(sessionId).cacheDir).toBe(cacheDir)
    await sessions.endSession(sessionId)
    expect(sessions.resolve(sessionId).cacheDir).toBe(cacheDir)
    sessions.cleanupAll()
  })

  it('cleanupAll removes every session directory', async () => {
    const sessions = new SessionManager()
    const first = await sessions.createSession()
    const second = await sessions.createSession()

    expect(existsSync(first.sessionId)).toBe(true)
    expect(existsSync(second.sessionId)).toBe(true)

    sessions.cleanupAll()

    expect(existsSync(first.sessionId)).toBe(false)
    expect(existsSync(second.sessionId)).toBe(false)
  })

  it('cleanupAll still removes a session that was ended (files kept until quit)', async () => {
    const sessions = new SessionManager()
    const { sessionId } = await sessions.createSession()

    // endSession without cleanup forgets the session but keeps files on disk.
    await sessions.endSession(sessionId)
    expect(existsSync(sessionId)).toBe(true)

    sessions.cleanupAll()
    expect(existsSync(sessionId)).toBe(false)
  })
  it('keepOnQuit leaves capture folders on disk and reports them', async () => {
    const sessions = new SessionManager(true)
    const { sessionId } = await sessions.createSession()
    await sessions.stageFrame(sessionId, new Uint8Array([1, 2, 3]))

    expect(sessions.cleanupAll()).toEqual([sessionId])
    expect(existsSync(sessionId)).toBe(true)
    rmSync(sessionId, { recursive: true, force: true })
  })

  it('discards only folders it made, whether or not the session ended', async () => {
    const sessions = new SessionManager()
    const { sessionId } = await sessions.createSession()
    await sessions.endSession(sessionId)
    await sessions.discard(sessionId)
    expect(existsSync(sessionId)).toBe(false)
    await expect(sessions.discard('/etc')).resolves.toBeUndefined()
    expect(existsSync('/etc')).toBe(true)
  })
})
