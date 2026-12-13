import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Da3ExtraSize } from '../../shared/ipc'
import { downloadPinnedFile } from './download'
import {
  buildMarker,
  markerMatchesPins,
  parseMarker,
  type DownloadedFile,
  type PinnedFile,
} from './integrity'

/**
 * The optional larger Depth Anything 3 weights, each an extra download on top
 * of the DA3 pack, so nobody fetches gigabytes from the command line or, worse,
 * silently at scan time.
 *
 * - **Large** places cameras far better than Base (the DA3 paper's unposed DTU
 *   pose AUC at 3 degrees: 70.2 against 60.1) at three times the size.
 * - **Giant** is the only size with the Gaussian splat head, which the
 *   "learned" splat needs. It is 5.4 GB and needs about 12 GB of graphics
 *   memory to spare: on a 16 GB M1 it ran out of memory on two views even in
 *   half precision (docs/HANDOFF.md, release 1.3.0).
 *
 * Licence: the DA3 project lists both as CC BY-NC 4.0, non-commercial use
 * only (Large's 1.1 model card says Apache-2.0; until the authors settle it the
 * app shows the stricter licence). Neither is ever downloaded unless the user
 * asks.
 *
 * The 1.1 checkpoints, not the originals: the DA3 README says the -1.1 models
 * were retrained after a training bug and should be preferred. Each is pinned
 * to one revision, with sizes and hashes from the Hugging Face API for that
 * commit, and verified while it streams, as the Base weights are.
 *
 * Electron-free; Da3Pack owns one per size and sequences them with the pack.
 */

export const NON_COMMERCIAL = 'CC BY-NC 4.0'
export const NON_COMMERCIAL_URL = 'https://creativecommons.org/licenses/by-nc/4.0/'

export interface ExtraWeightsSpec {
  size: Da3ExtraSize
  /** For progress messages: "Depth Anything 3 Large". */
  label: string
  /** Folder under `<pack>/models`. */
  folder: string
  /** The sidecar loads this size from the folder this variable names. */
  env: string
  repo: string
  files: PinnedFile[]
}

function hubRepo(name: string, revision: string): string {
  return `https://huggingface.co/depth-anything/${name}/resolve/${revision}`
}

export const LARGE: ExtraWeightsSpec = {
  size: 'large',
  label: 'Depth Anything 3 Large',
  folder: 'da3-large-1.1',
  env: 'MONOCLE_DA3_LARGE_CKPT',
  repo: hubRepo('DA3-LARGE-1.1', '0e109ae307c5982f319a67cf6f9f99ccdc0ec97c'),
  files: [
    { name: 'config.json', sizeBytes: 1213, sha256: '' },
    {
      name: 'model.safetensors',
      sizeBytes: 1_643_843_860,
      sha256: '739905c423cf0d6ccaf9e61a8401d82ba1ac32d7f4d3ee6dca8f92b377633f64',
    },
  ],
}

export const GIANT: ExtraWeightsSpec = {
  size: 'giant',
  label: 'Depth Anything 3 Giant',
  folder: 'da3-giant-1.1',
  env: 'MONOCLE_DA3_GIANT_CKPT',
  repo: hubRepo('DA3-GIANT-1.1', '72ee9f89ce4e50d704e9d55ee9c646ec8dc25a19'),
  files: [
    { name: 'config.json', sizeBytes: 1880, sha256: '' },
    {
      name: 'model.safetensors',
      sizeBytes: 5_422_814_644,
      sha256: '1e47a08338ca73a6d6a21d37fd060b26b993b672bc6ddf6295fe474df2592001',
    },
  ],
}

export const EXTRA_WEIGHTS: Record<Da3ExtraSize, ExtraWeightsSpec> = { large: LARGE, giant: GIANT }

export function weightsSize(spec: ExtraWeightsSpec): number {
  return spec.files.reduce((sum, pin) => sum + pin.sizeBytes, 0)
}

const MARKER_VERSION = 1
const MARKER = 'installed.json'

/** The filesystem reads the installed check needs (see Da3Pack's PackFileSystem). */
export interface ModelFileSystem {
  readText(path: string): string | null
  fileSize(path: string): number | null
}

export class Da3ExtraWeights {
  constructor(
    readonly spec: ExtraWeightsSpec,
    /** The folder the weights live in, the one the sidecar loads. */
    readonly dir: string,
    private readonly fs: ModelFileSystem,
  ) {}

  get sizeBytes(): number {
    return weightsSize(this.spec)
  }

  /** The weights are present and still the size the download verified. */
  isInstalled(): boolean {
    const records = parseMarker(this.fs.readText(join(this.dir, MARKER)), MARKER_VERSION)
    if (!records || !markerMatchesPins(records, this.spec.files)) return false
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
    const total = this.sizeBytes
    try {
      const downloaded: DownloadedFile[] = []
      let completed = 0
      for (const pin of this.spec.files) {
        const record = await downloadPinnedFile(
          `${this.spec.repo}/${pin.name}`,
          join(this.dir, pin.name),
          pin,
          signal,
          (bytesOnDisk) => onFraction(Math.min((completed + bytesOnDisk) / total, 1)),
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
