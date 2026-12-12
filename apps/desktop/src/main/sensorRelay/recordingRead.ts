/**
 * Reading a session's recording back for the page, which re-fuses the frames
 * a hand-held scan kept (the rebuild). The page names a take's folder and
 * files in it; both must match the names the recorder writes, so a request
 * reaches nothing else in the session.
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RecordingReadRequest } from '../../shared/sensorRelay'
import { isRecordingFolder } from './recordingDir'

/** Files per request: about 20 MB of depth and colour at VGA. */
export const MAX_FILES_PER_READ = 64

const FILE = /^(frames\.jsonl|recording\.json|depth\/\d{6}\.png|color\/\d{6}\.(jpg|png))$/

/** Check a page's request to read a recording. */
export function recordingReadRequest(request: unknown): RecordingReadRequest {
  if (typeof request !== 'object' || request === null) {
    throw new Error('a recording read must be an object')
  }
  const { sessionId, folder, files } = request as Record<string, unknown>
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new Error('a recording read needs a session id')
  }
  if (typeof folder !== 'string' || !isRecordingFolder(folder)) {
    throw new Error('a recording read names a recording folder of the session')
  }
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES_PER_READ) {
    throw new Error(`a recording read lists 1 to ${MAX_FILES_PER_READ} files`)
  }
  for (const file of files) {
    if (typeof file !== 'string' || !FILE.test(file)) {
      throw new Error('a recording read may name only the files a recording holds')
    }
  }
  return { sessionId, folder, files: files as string[] }
}

/** The files' bytes, in the order asked, from the recording in `framesDir`. */
export function readRecordingFiles(
  framesDir: string,
  request: RecordingReadRequest,
): Promise<Uint8Array[]> {
  const folder = join(framesDir, request.folder)
  return Promise.all(request.files.map((file) => readFile(join(folder, file))))
}
