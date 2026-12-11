import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const { nextRecordingDir } = await import('./recordingDir')
const { stopWhenGone } = await import('./ipc')

let root = ''
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

describe('nextRecordingDir', () => {
  it('numbers takes so a second never overwrites the first', async () => {
    root = await mkdtemp(join(tmpdir(), 'monocle-takes-'))
    expect(await nextRecordingDir(root)).toBe(join(root, 'recording'))
    await mkdir(join(root, 'recording'))
    expect(await nextRecordingDir(root)).toBe(join(root, 'recording-2'))
    await mkdir(join(root, 'recording-2'))
    expect(await nextRecordingDir(root)).toBe(join(root, 'recording-3'))
  })
})

describe('stopWhenGone', () => {
  it.each(['did-navigate', 'render-process-gone', 'destroyed'])(
    'stops the stream once when the page emits %s',
    (name) => {
      const page = new EventEmitter()
      const stop = vi.fn()
      stopWhenGone(page as never, stop)
      page.emit(name)
      page.emit('destroyed')
      expect(stop).toHaveBeenCalledTimes(1)
      expect(page.eventNames()).toEqual([])
    },
  )

  it('lets go of the page when disposed', () => {
    const page = new EventEmitter()
    const stop = vi.fn()
    const dispose = stopWhenGone(page as never, stop)
    dispose()
    page.emit('destroyed')
    expect(stop).not.toHaveBeenCalled()
    expect(page.eventNames()).toEqual([])
  })
})
