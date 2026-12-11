/**
 * Where a depth recording goes inside a capture session. The first take is
 * `recording`; streaming again in the same session writes `recording-2`,
 * `recording-3` and so on, so one take never overwrites another.
 */

import { access } from 'node:fs/promises'
import { join } from 'node:path'

export const RECORDING_DIR = 'recording'

export async function nextRecordingDir(framesDir: string): Promise<string> {
  for (let take = 1; ; take++) {
    const dir = join(framesDir, take === 1 ? RECORDING_DIR : `${RECORDING_DIR}-${take}`)
    try {
      await access(dir)
    } catch {
      return dir
    }
  }
}
