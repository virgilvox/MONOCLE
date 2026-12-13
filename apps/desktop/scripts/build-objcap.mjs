// Build the Object Capture helper (native/objcap/objcap.swift) into
// resources/bin/objcap, for the Photogrammetry method on macOS.
//
// macOS only: on other platforms this prints a note and exits 0, and the
// sidecar's COLMAP engine is used instead. Needs the Xcode command line tools
// (swiftc). The binary targets macOS 12, the first with Object Capture, for
// the architecture of this machine unless MONOCLE_OBJCAP_ARCH names another.
import { execFileSync } from 'node:child_process'
import { mkdirSync, existsSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = join(root, 'native', 'objcap', 'objcap.swift')
const outDir = join(root, 'resources', 'bin')
const out = join(outDir, 'objcap')

if (process.platform !== 'darwin') {
  console.log('objcap: not macOS, skipping (Photogrammetry uses COLMAP here)')
  process.exit(0)
}

const arch = process.env.MONOCLE_OBJCAP_ARCH || (process.arch === 'arm64' ? 'arm64' : 'x86_64')
mkdirSync(outDir, { recursive: true })
if (existsSync(out)) rmSync(out)
execFileSync(
  'xcrun',
  [
    'swiftc',
    '-O',
    '-parse-as-library',
    '-target',
    `${arch}-apple-macos12.0`,
    '-framework',
    'RealityKit',
    source,
    '-o',
    out,
  ],
  { stdio: 'inherit' },
)
console.log(`objcap: built ${out} (${arch}, macOS 12+)`)
