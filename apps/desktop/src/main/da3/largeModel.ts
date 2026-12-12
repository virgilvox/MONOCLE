import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { downloadPinnedFile } from './download'
import {
  buildMarker,
  markerMatchesPins,
  parseMarker,
  type DownloadedFile,
  type PinnedFile,
} from './integrity'

/**
 * The optional Depth Anything 3 Large weights, an extra download on top of the
 * DA3 pack. Large places cameras far better than Base (the DA3 paper's unposed
 * DTU pose AUC at 3 degrees: 70.2 against 60.1) at three times the size.
 *
 * Licence: the DA3 project lists Large as CC BY-NC 4.0, non-commercial use
 * only. The 1.1 checkpoint's own model card says Apache-2.0; until the authors
 * settle it the app shows the stricter licence, and never downloads Large
 * unless the user asks.
 *
 * The 1.1 checkpoint, not the original: the DA3 README says the -1.1 models
 * were retrained after a training bug and should be preferred. Pinned to one
 * revision, sizes and hashes from the Hugging Face API for that commit, and
 * verified while it streams, as the Base weights are.
 *
 * Electron-free; Da3Pack owns one and sequences it with the rest of the pack.
 */

export const LARGE_LICENCE = 'CC BY-NC 4.0'
export const LARGE_LICENCE_URL = 'https://creativecommons.org/licenses/by-nc/4.0/'

const LARGE_REVISION = '0e109ae307c5982f319a67cf6f9f99ccdc0ec97c'
const LARGE_REPO = `https://huggingface.co/depth-anything/DA3-LARGE-1.1/resolve/${LARGE_REVISION}`
export const LARGE_FILES: PinnedFile[] = [
  { name: 'config.json', sizeBytes: 1213, sha256: '' },
  {
    name: 'model.safetensors',
    sizeBytes: 1_643_843_860,
    sha256: '739905c423cf0d6ccaf9e61a8401d82ba1ac32d7f4d3ee6dca8f92b377633f64',
  },
]
export const LARGE_SIZE_BYTES = LARGE_FILES.reduce((sum, pin) => sum + pin.sizeBytes, 0)

const MARKER_VERSION = 1
const MARKER = 'installed.json'

/** The filesystem reads the installed check needs (see Da3Pack's PackFileSystem). */
export interface ModelFileSystem {
  readText(path: string): string | null
  fileSize(path: string): number | null
}

export class Da3LargeModel {
  constructor(
    /** The folder the weights live in, the one the sidecar loads. */
    readonly dir: string,
    private readonly fs: ModelFileSystem,
  ) {}

  /** The weights are present and still the size the download verified. */
  isInstalled(): boolean {
    const records = parseMarker(this.fs.readText(join(this.dir, MARKER)), MARKER_VERSION)
    if (!records || !markerMatchesPins(records, LARGE_FILES)) return false
    return records.every(
      (record) => this.fs.fileSize(join(this.dir, record.name)) === record.sizeBytes,
    )
  }

  /**
   * Download and verify the weights, reporting the fraction done. Anything
   * left by a failed or cancelled download is removed.
   */
  async install(signal: AbortSignal, onFraction: (fraction: number) => void): Promise<void> {
    await rm(this.dir, { recursive: true, force: true })
    await mkdir(this.dir, { recursive: true })
    try {
      const downloaded: DownloadedFile[] = []
      let completed = 0
      for (const pin of LARGE_FILES) {
        const record = await downloadPinnedFile(
          `${LARGE_REPO}/${pin.name}`,
          join(this.dir, pin.name),
          pin,
          signal,
          (bytesOnDisk) => onFraction(Math.min((completed + bytesOnDisk) / LARGE_SIZE_BYTES, 1)),
        )
        downloaded.push(record)
        completed += pin.sizeBytes
      }
      await writeFile(join(this.dir, MARKER), buildMarker(MARKER_VERSION, downloaded))
    } catch (error) {
      await this.remove().catch(() => {})
      throw error
    }
  }

  async remove(): Promise<void> {
    await rm(this.dir, { recursive: true, force: true })
  }
}
