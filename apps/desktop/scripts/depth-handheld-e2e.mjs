// Runs a hand-held depth scan end to end in the built app, on a depth
// recording played back as the live sensor
// (sidecar/monocle_sidecar/sensors/replay.py), then scores the poses the app
// tracked live against the recording's ground truth.
//
//   pnpm --filter @monoclejs/desktop build
//   node apps/desktop/scripts/depth-handheld-e2e.mjs RECORDING_DIR
//     [--preset room|person|object]   what the scan is set to (default room)
//     [--seconds N]                   finish after N s, not at the recording's end
//     [--max-ate-mm 40]               the pose error that fails the run
//     [--shot out.png]                the window while scanning
//     [--model out.ply]               a copy of the exported model
//     [--keep DIR]                    copies of the scan record and fused surface
//
// RECORDING_DIR is a recording with true poses, as scripts/public-data/convert.py
// writes from TUM RGB-D. The replay keeps the recorded pace, so the tracker
// meets frames as fast as a real sensor sends them and skips what it cannot
// keep up with. A recording's colour goes with each frame, as a sensor's
// registered colour would. Markerless tracking is turned on for the run. Exits 1 when a
// check fails. Needs the sidecar's Python environment and WebGPU.
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { absoluteTrajectoryError } from '@monoclejs/fusion'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const [recordingArg, ...rest] = process.argv.slice(2)
if (!recordingArg) {
  console.error('usage: depth-handheld-e2e.mjs RECORDING_DIR [options]')
  process.exit(2)
}
const recordingDir = resolve(recordingArg)
const option = (name, fallback) => {
  const at = rest.indexOf(`--${name}`)
  return at >= 0 ? rest[at + 1] : fallback
}
const preset = option('preset', 'room')
const seconds = option('seconds', null)
const maxAteMm = Number(option('max-ate-mm', '40'))
const shotPath = option('shot', null)
const modelPath = option('model', null)
const keepDir = option('keep', null)

/** Row-major 4x4 rows, or 16 numbers, to a column-major Float64Array. */
function columnMajor(pose) {
  const flat = Array.isArray(pose[0]) ? pose.flat() : pose
  const m = new Float64Array(16)
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) m[c * 4 + r] = flat[r * 4 + c]
  return m
}

/** Vertex and face counts of a PLY, and whether its vertices have colours. */
function plyCounts(bytes) {
  const header = bytes.subarray(0, bytes.indexOf('end_header')).toString('latin1')
  return {
    vertices: Number(/element vertex (\d+)/.exec(header)?.[1] ?? 0),
    faces: Number(/element face (\d+)/.exec(header)?.[1] ?? 0),
    coloured: /property uchar red/.test(header),
  }
}

async function findSession(root) {
  const names = (await readdir(root)).filter((name) => name.startsWith('monocle-scan-'))
  const withTimes = await Promise.all(
    names.map(async (name) => ({ name, at: (await stat(join(root, name))).mtimeMs })),
  )
  withTimes.sort((a, b) => b.at - a.at)
  if (!withTimes[0]) throw new Error('no scan session was kept')
  return join(root, withTimes[0].name)
}

const recorded = (await readFile(join(recordingDir, 'frames.jsonl'), 'utf8'))
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
const truthByFrame = new Map(
  recorded
    .filter((record) => record.pose)
    .map((record) => [record.index, columnMajor(record.pose)]),
)
// The replay sends a frame's colour when the recording has it.
const recordedColour = recorded.some((record) => record.color)
if (truthByFrame.size === 0) throw new Error('the recording has no true poses to score against')

const userData = await mkdtemp(join(tmpdir(), 'monocle-e2e-data-'))
const appTmp = await mkdtemp(join(tmpdir(), 'monocle-e2e-tmp-'))
const app = await electron.launch({
  executablePath: electronPath,
  args: [appDir],
  env: {
    ...process.env,
    ELECTRON_RENDERER_URL: '',
    MONOCLE_USER_DATA: userData,
    MONOCLE_KEEP_SESSIONS: '1',
    MONOCLE_REPLAY_DIR: recordingDir,
    // Sessions are made under the temp folder: a fresh one to find this run's.
    TMPDIR: appTmp,
  },
})

const checks = []
const check = (name, passed, value) => {
  checks.push({ name, passed, value })
  console.log(`${passed ? 'pass' : 'FAIL'}  ${name}: ${value}`)
}
const timed = async (label, fn) => {
  const started = Date.now()
  await fn()
  console.log(`  ${label} in ${((Date.now() - started) / 1000).toFixed(1)} s`)
}

let exitCode = 1
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text())
  })
  // Set up as a user would have: the live depth camera, markerless tracking
  // on, and the preset chosen (lib/settingsCodec.ts).
  await page.evaluate((handheldPreset) => {
    localStorage.setItem(
      'monocle.settings',
      JSON.stringify({
        version: 1,
        setupDone: true,
        scanner: 'depth-camera',
        depthMode: 'live',
        markerless: true,
        handheldPreset,
      }),
    )
    localStorage.setItem('monocle.depth.simulate', '1')
  }, preset)
  await page.reload()
  await page.waitForLoadState('domcontentloaded')

  const button = (name) => page.getByRole('button', { name })

  await timed('depth camera started', async () => {
    await button(/use a simulated depth camera/i).click({ timeout: 30000 })
    await button(/stop the depth camera/i).waitFor({ timeout: 30000 })
  })

  const started = Date.now()
  await timed('scanned', async () => {
    await button(/^start scan$/i).click()
    const ended = page.getByText(/stopped sending frames/i).first()
    // Until the recording ends, or for --seconds if that comes first.
    const limit = seconds ? Number(seconds) * 1000 : 30 * 60 * 1000
    await ended.waitFor({ timeout: limit }).catch((error) => {
      if (!seconds) throw error
    })
    if (shotPath) await page.screenshot({ path: shotPath })
  })
  const scanSeconds = (Date.now() - started) / 1000

  // Finish: the scan's recorded frames are fused again in a finer volume.
  let outcome = ''
  await timed('rebuilt', async () => {
    await button(/^finish scan$/i).click()
    await button(/build the 3d model/i).waitFor({ timeout: 600000 })
    outcome =
      (await page
        .getByText(/^Rebuilt at|so the model is the live surface/)
        .first()
        .textContent({ timeout: 5000 })
        .catch(() => '')) ?? ''
  })

  await timed('model built', async () => {
    await button(/build the 3d model/i).click()
    await button(/new scan/i).waitFor({ timeout: 600000 })
  })

  const session = await findSession(appTmp)
  const record = JSON.parse(await readFile(join(session, 'frames/depth-handheld.json'), 'utf8'))
  if (keepDir) {
    await mkdir(keepDir, { recursive: true })
    for (const name of ['depth-handheld.json', 'fused-mesh.ply']) {
      await copyFile(join(session, 'frames', name), join(keepDir, name)).catch(() => undefined)
    }
  }
  check('tracked on the GPU', record.engine === 'gpu', record.engine)
  check('the chosen preset', record.preset === preset, record.preset)
  const withColour = record.frames.filter((f) => f.colour).length
  check(
    recordedColour ? 'tracked with colour' : 'tracked on depth (the recording has no colour)',
    recordedColour ? withColour >= 0.9 * record.frames.length : withColour === 0,
    `${withColour} of ${record.frames.length} frames`,
  )
  const placed = record.frames.filter((f) => f.pose)
  const fused = record.frames.filter((f) => f.fused)
  console.log(
    `  ${record.frames.length} frames tracked, ${record.skipped} skipped while busy, ` +
      `${(record.frames.length / scanSeconds).toFixed(1)} tracked a second`,
  )
  check(
    'frames placed',
    placed.length >= 0.9 * record.frames.length,
    `${placed.length} of ${record.frames.length}, ${fused.length} fused`,
  )
  const estimate = []
  const truth = []
  for (const frame of record.frames) {
    const known = truthByFrame.get(frame.frame)
    if (!known) continue
    estimate.push(frame.pose ? columnMajor(frame.pose) : null)
    truth.push(known)
  }
  const ate = absoluteTrajectoryError(estimate, truth)
  check(
    'pose error (ATE rmse)',
    ate.rmse * 1000 <= maxAteMm,
    `${(ate.rmse * 1000).toFixed(1)} mm over ${ate.count} poses, ` +
      `median ${(ate.median * 1000).toFixed(1)}, max ${(ate.max * 1000).toFixed(1)}`,
  )

  const recording = record.recording
  check(
    'frames recorded',
    recording && recording.frames >= 0.9 * record.frames.length && recording.dropped === 0,
    recording ? `${recording.frames} in ${recording.folder}, ${recording.dropped} dropped` : 'none',
  )
  const rebuild = record.rebuild
  const liveVoxel = record.grid.voxelSize
  check(
    'surface rebuilt finer than live',
    rebuild && rebuild.grid.voxelSize < liveVoxel && rebuild.frames >= 0.9 * fused.length,
    rebuild
      ? `${(rebuild.grid.voxelSize * 1000).toFixed(1)} mm (live ${(liveVoxel * 1000).toFixed(1)}), ` +
          `${rebuild.grid.dims.join('x')}, ${rebuild.frames} frames; "${outcome.trim()}"`
      : outcome.trim() || 'not rebuilt',
  )

  const mesh = plyCounts(await readFile(join(session, 'frames/fused-mesh.ply')))
  check('surface fused', mesh.faces > 5000, `${mesh.vertices} vertices, ${mesh.faces} triangles`)
  check('surface coloured', mesh.coloured === recordedColour, String(mesh.coloured))
  const outputs = await readdir(join(session, 'output'))
  const meshes = outputs.filter((name) => /\.(ply|obj|glb|stl)$/i.test(name))
  check('model exported', meshes.length > 0, meshes.join(', ') || 'nothing')
  if (modelPath && outputs.includes('scan.ply')) {
    await copyFile(join(session, 'output', 'scan.ply'), modelPath)
  }
  if (outputs.includes('scan.ply')) {
    const exported = plyCounts(await readFile(join(session, 'output', 'scan.ply')))
    check('model coloured', exported.coloured === recordedColour, String(exported.coloured))
  }
  check('no page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | ') || 'none')
  exitCode = checks.every((c) => c.passed) ? 0 : 1
} catch (error) {
  console.error(String(error?.message ?? error))
} finally {
  // The scan was never saved, so quitting asks whether to discard it; this
  // answers "discard" for the test, and quit then cleans up as usual.
  await app
    .evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => 1
    })
    .catch(() => {})
  await app.close()
  await rm(userData, { recursive: true, force: true })
  if (exitCode === 0) await rm(appTmp, { recursive: true, force: true })
  else console.log(`kept the session for a look: ${appTmp}`)
}
process.exit(exitCode)
