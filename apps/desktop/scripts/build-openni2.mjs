// Build the OpenNI2 runtime (sidecar/native/openni2/build.sh) into
// resources/openni2, so the packaged app opens an Orbbec Astra or another
// OpenNI2 depth camera without anyone running a build by hand.
//
// macOS on Apple Silicon only, which is what build.sh supports; elsewhere this
// prints a note and exits 0, and the app offers depth recordings to import
// instead. Needs the Xcode command line tools, git and curl. Skips the build
// when resources/openni2 already holds the runtime (pass --force to rebuild).
// The libraries target macOS 12 (build.sh sets MACOSX_DEPLOYMENT_TARGET).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const script = join(root, '..', '..', 'sidecar', 'native', 'openni2', 'build.sh')
const out = join(root, 'resources', 'openni2')
const library = join(out, 'libOpenNI2.dylib')

if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  console.log('openni2: not macOS on Apple Silicon, skipping (depth recordings still import)')
  process.exit(0)
}
if (existsSync(library) && !process.argv.includes('--force')) {
  console.log(`openni2: already built in ${out}`)
  process.exit(0)
}

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
try {
  execFileSync('bash', [script], {
    stdio: 'inherit',
    env: { ...process.env, OPENNI2_DIST: out, JOBS: process.env.JOBS || '3' },
  })
} catch (error) {
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, '.gitkeep'), '')
  throw error
}
// The sample is a developer's first check, not something the app runs.
rmSync(join(out, 'SimpleRead'), { force: true })
writeFileSync(join(out, '.gitkeep'), '')
console.log(`openni2: built into ${out}`)
