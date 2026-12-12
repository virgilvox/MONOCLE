import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isRecordingFolder } from './recordingDir'
import { MAX_FILES_PER_READ, readRecordingFiles, recordingReadRequest } from './recordingRead'

let root = ''
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

describe('recording reads', () => {
  it('knows the folders nextRecordingDir names', () => {
    expect(['recording', 'recording-2', 'recording-17'].every(isRecordingFolder)).toBe(true)
    for (const name of ['recording-0', 'recording-01', 'recordings', '../recording', 'depth']) {
      expect(isRecordingFolder(name)).toBe(false)
    }
  })

  it('accepts the files a recording holds', () => {
    const request = {
      sessionId: '/tmp/monocle-session-x',
      folder: 'recording-2',
      files: ['frames.jsonl', 'recording.json', 'depth/000012.png', 'color/000012.jpg'],
    }
    expect(recordingReadRequest(request)).toEqual(request)
  })

  it.each([
    ['no session', { folder: 'recording', files: ['frames.jsonl'] }],
    ['another folder', { sessionId: 's', folder: '..', files: ['frames.jsonl'] }],
    ['a path out', { sessionId: 's', folder: 'recording', files: ['../intrinsics.json'] }],
    ['a nested path', { sessionId: 's', folder: 'recording', files: ['depth/../../x.png'] }],
    ['an odd name', { sessionId: 's', folder: 'recording', files: ['depth/12.png'] }],
    ['nothing', { sessionId: 's', folder: 'recording', files: [] }],
    [
      'too much at once',
      {
        sessionId: 's',
        folder: 'recording',
        files: Array.from({ length: MAX_FILES_PER_READ + 1 }, () => 'frames.jsonl'),
      },
    ],
  ])('refuses %s', (_name, request) => {
    expect(() => recordingReadRequest(request)).toThrow()
  })

  it('reads the files in the order asked', async () => {
    root = await mkdtemp(join(tmpdir(), 'monocle-read-'))
    await mkdir(join(root, 'recording', 'depth'), { recursive: true })
    await writeFile(join(root, 'recording', 'frames.jsonl'), 'a')
    await writeFile(join(root, 'recording', 'depth', '000000.png'), Uint8Array.of(1, 2))
    const files = await readRecordingFiles(root, {
      sessionId: root,
      folder: 'recording',
      files: ['depth/000000.png', 'frames.jsonl'],
    })
    expect(files.map((f) => Array.from(f))).toEqual([[1, 2], [97]])
  })
})
