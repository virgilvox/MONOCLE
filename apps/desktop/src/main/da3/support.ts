/**
 * Whether this machine can run the Depth Anything 3 multi-view pack, and if not,
 * why.
 *
 * DA3 needs PyTorch, and torch's prebuilt wheels decide where the pack can
 * install: there is no x86_64-macOS torch wheel past 2.2, and arm64 Linux has
 * no open3d/pycolmap wheels. On Apple Silicon the GPU (MPS) needs macOS 12.3,
 * and from torch 2.5 on, MPS refuses anything older than macOS 13 (14 from
 * 2.9), so macOS 12 and 13 get torch 2.4.1 pinned (torchPins); the sidecar
 * patches DA3 to run on it (monocle_sidecar/models/mps_compat.py). So the
 * pack is only offered where the whole stack actually installs; everywhere else
 * the UI shows the plain reason instead of letting a multi-gigabyte download run
 * only to fail at `pip install`.
 *
 * Pure and injectable so it is unit tested without touching the real OS.
 */

export interface Da3Support {
  supported: boolean
  /** A plain sentence shown in the UI when unsupported. Empty when supported. */
  reason: string
}

export interface Da3Platform {
  platform: NodeJS.Platform
  arch: string
  /** os.release() (the Darwin kernel version on macOS), used to derive the macOS major. */
  release: string
}

// Darwin kernel -> macOS: 21.4 = 12.3 (the MPS floor), 22 = 13, 23 = 14.
const MIN_DARWIN: [number, number] = [21, 4]
// Below this Darwin major, current torch has no MPS; pin the 2.4 line.
const CURRENT_TORCH_DARWIN_MAJOR = 23
const MACOS_12_TORCH_PINS = ['torch==2.4.1', 'torchvision==0.19.1']

function darwinVersion(release: string): [number, number] | null {
  const [major, minor] = release.split('.').map((part) => Number.parseInt(part, 10))
  if (!Number.isFinite(major)) return null
  return [major as number, Number.isFinite(minor) ? (minor as number) : 0]
}

/** Extra pip requirements that pin torch where current torch cannot use the GPU. */
export function torchPins({ platform, arch, release }: Da3Platform): string[] {
  if (platform !== 'darwin' || arch !== 'arm64') return []
  const version = darwinVersion(release)
  if (!version || version[0] >= CURRENT_TORCH_DARWIN_MAJOR) return []
  return [...MACOS_12_TORCH_PINS]
}

/** Assess whether the DA3 download can install and run here. */
export function da3Support({ platform, arch, release }: Da3Platform): Da3Support {
  if (platform === 'darwin') {
    if (arch !== 'arm64') {
      return {
        supported: false,
        reason: 'Depth Anything 3 needs an Apple Silicon Mac; PyTorch has no Intel-Mac build.',
      }
    }
    const version = darwinVersion(release)
    const tooOld =
      !version ||
      version[0] < MIN_DARWIN[0] ||
      (version[0] === MIN_DARWIN[0] && version[1] < MIN_DARWIN[1])
    if (tooOld) {
      return {
        supported: false,
        reason: 'Depth Anything 3 needs macOS 12.3 or newer, the first with GPU support for it.',
      }
    }
    return { supported: true, reason: '' }
  }
  if (platform === 'win32') {
    return arch === 'x64'
      ? { supported: true, reason: '' }
      : { supported: false, reason: 'Depth Anything 3 needs 64-bit Windows.' }
  }
  if (platform === 'linux') {
    return arch === 'x64'
      ? { supported: true, reason: '' }
      : {
          supported: false,
          reason: 'Depth Anything 3 is not available on ARM Linux (no prebuilt wheels).',
        }
  }
  return { supported: false, reason: 'Depth Anything 3 is not available on this platform.' }
}
