// Tracks a depth recording with the GPU tracker and the hand-held session the
// app runs, in the Chromium the app ships, and scores the poses against the
// recording's ground truth (TUM-style ATE after rigid alignment, and RPE).
//
//   node apps/desktop/scripts/track-recording.mjs RECORDING_DIR
//     [--preset room|person|object]   the app's volume preset (VOLUME_PRESETS)
//     [--size 5.12] [--voxel 0.02] [--truncation 0.08]   override the preset
//     [--frames N] [--start 0] [--every 1]
//     [--max-depth 4]                the preset's own by default
//     [--track '{"robustK":3}']      GPU tracker overrides (JSON)
//     [--handheld '{"lostAfter":5}'] session overrides (JSON)
//     [--poses OUT.jsonl]            each frame's tracked pose (row-major)
//     [--mesh OUT.ply]               the live volume's surface
//     [--no-colour]                  depth only, even if the recording has colour
//     [--world-frame]                start at the first true pose, not the first camera
//     [--quiet]
//
// The session starts in its first camera's frame, as the app's does, so the
// volume sits where the app would put it; the ATE aligns the estimate to the
// truth rigidly and the RPE is relative, so neither depends on the frame.
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { build } from 'vite'

const here = dirname(fileURLToPath(import.meta.url))
const [recordingDir, ...rest] = process.argv.slice(2)
if (!recordingDir) {
  console.error('usage: track-recording.mjs RECORDING_DIR [options]')
  process.exit(2)
}
const option = (name, fallback) => {
  const at = rest.indexOf(`--${name}`)
  return at >= 0 ? rest[at + 1] : fallback
}
const quiet = rest.includes('--quiet')
// Colour frames feed the tracker's colour term when the recording has them.
const useColour = !rest.includes('--no-colour')
// The app's scan frame is its first camera, and the volume is axis-aligned in
// it; starting at the true pose instead aligns the box with the dataset's
// world, which can hide a room that does not fit (kt2 lost half its views).
const worldFrame = rest.includes('--world-frame')
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const { VOLUME_PRESETS } = await loadModule(
  join(here, '../../../packages/fusion/src/track/handheld/volumePlacement.ts'),
)
const kind = option('preset', 'room')
if (!VOLUME_PRESETS[kind]) throw new Error(`no preset ${kind}`)
const preset = {
  kind,
  ...VOLUME_PRESETS[kind],
  ...(option('size') ? { size: Number(option('size')) } : {}),
  ...(option('voxel') ? { voxel: Number(option('voxel')) } : {}),
  ...(option('truncation') ? { truncation: Number(option('truncation')) } : {}),
}
const start = Number(option('start', '0'))
const every = Number(option('every', '1'))
const maxDepth = Number(option('max-depth', String(preset.maxDepth)))
const track = JSON.parse(option('track', '{}'))
const handheld = JSON.parse(option('handheld', '{}'))

const { decodePng16 } = await loadModule(join(here, '../src/main/sensorRelay/png16.ts'))
const { absoluteTrajectoryError, relativePoseError } = await loadModule(
  join(here, '../../../packages/fusion/src/evaluate/trajectory.ts'),
)
const manifest = JSON.parse(await readFile(join(recordingDir, 'recording.json'), 'utf8'))
let records = (await readFile(join(recordingDir, 'frames.jsonl'), 'utf8'))
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
  .slice(start)
  .filter((_, i) => i % every === 0)
const frameLimit = Number(option('frames', String(records.length)))
records = records.slice(0, frameLimit)
const s = manifest.sensor
const camera = {
  fx: s.k[0][0],
  fy: s.k[1][1],
  cx: s.k[0][2],
  cy: s.k[1][2],
  width: s.width,
  height: s.height,
}

const columnMajor = (rowMajor) => {
  const m = new Float64Array(16)
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) m[c * 4 + r] = rowMajor[r * 4 + c]
  return m
}
const rawOf = async (record) => {
  const image = decodePng16(await readFile(join(recordingDir, record.file)))
  return Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength).toString(
    'base64',
  )
}

const colourOf = async (record) => {
  if (!useColour || !record.color) return undefined
  const type = record.color.endsWith('.png') ? 'image/png' : 'image/jpeg'
  return { b64: (await readFile(join(recordingDir, record.color))).toString('base64'), type }
}

const code = await bundle(join(here, 'gpu-harness/trackRecordingEntry.ts'), 'iife')
const app = await electron.launch({
  executablePath: electronPath,
  args: [join(here, 'gpu-harness/main.cjs')],
})
let exitCode = 1
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.addScriptTag({ content: code })
  const ready = await page.evaluate((cfg) => globalThis.Track.setup(cfg), {
    camera,
    preset,
    firstPose: worldFrame ? Array.from(columnMajor(records[0].pose)) : IDENTITY,
    firstRaw: await rawOf(records[0]),
    firstColour: await colourOf(records[0]),
    depth: { scale: 0.001, minDepth: 0.3, maxDepth },
    track,
    handheld,
  })
  if (ready.errors.length) throw new Error(`GPU errors: ${ready.errors.join('; ')}`)
  const frames = [ready.first]
  const started = performance.now()
  for (let i = 1; i < records.length; i++) {
    const frame = await page.evaluate(
      ([depth, colour]) => globalThis.Track.addFrame(depth, colour),
      [await rawOf(records[i]), await colourOf(records[i])],
    )
    frames.push(frame)
    if (frame.pose) {
      const t = records[i].pose
      frame.errMm =
        1000 * Math.hypot(frame.pose[12] - t[3], frame.pose[13] - t[7], frame.pose[14] - t[11])
    }
    if (!quiet && i % 100 === 0) {
      const recent = frames.slice(-100)
      const errs = recent.filter((f) => f.errMm !== undefined).map((f) => f.errMm)
      const count = (status) => recent.filter((f) => f.status === status).length
      const share = recent.filter((f) => f.share !== null).map((f) => f.share)
      console.error(
        `frame ${i}: good ${count('good')} poor ${count('poor')} failed ${count('failed')} lost ${count('lost')}` +
          ` share ${(share.reduce((a, b) => a + b, 0) / Math.max(1, share.length)).toFixed(2)}` +
          ` error ${errs.length ? Math.max(...errs).toFixed(0) : '-'} mm`,
      )
    }
  }
  const wall = (performance.now() - started) / 1000
  const { gpuMs, errors } = await page.evaluate(() => globalThis.Track.stats())
  if (errors.length) throw new Error(`GPU errors: ${errors.join('; ')}`)

  const estimate = frames.map((f) => (f.pose ? Float64Array.from(f.pose) : null))
  const truth = records.map((r) => columnMajor(r.pose))
  const ate = absoluteTrajectoryError(estimate, truth)
  const rpe = relativePoseError(estimate, truth, Math.max(1, Math.round(30 / every)))
  const tally = (status) => frames.filter((f) => f.status === status).length
  const summary = {
    recording: manifest.source ?? recordingDir,
    frames: frames.length,
    preset,
    good: tally('good'),
    poor: tally('poor'),
    failed: tally('failed'),
    lost: tally('lost'),
    relocalised: frames.filter((f) => f.relocalised).length,
    fused: frames.filter((f) => f.fused).length,
    ateRmseMm: +(ate.rmse * 1000).toFixed(1),
    ateMedianMm: +(ate.median * 1000).toFixed(1),
    ateMaxMm: +(ate.max * 1000).toFixed(1),
    posesScored: ate.count,
    rpeMmPerSecond: +(rpe.translation.rmse * 1000).toFixed(1),
    rpeDegPerSecond: +((rpe.rotation.rmse * 180) / Math.PI).toFixed(2),
    msPerFrame: +(gpuMs / Math.max(1, frames.length - 1)).toFixed(1),
    wallSeconds: +wall.toFixed(1),
  }
  const posesOut = option('poses')
  if (posesOut) {
    const lines = frames.map((f, i) =>
      JSON.stringify({
        index: records[i].index,
        status: f.status,
        fused: f.fused,
        share: f.share,
        free: f.free,
        rms: f.rms,
        jump: f.jump,
        angle: f.angle,
        cond: f.cond,
        eig: f.eig,
        it: f.it,
        pose: f.pose ? rowMajor(f.pose) : null,
      }),
    )
    await writeFile(posesOut, lines.join('\n') + '\n')
  }
  const meshOut = option('mesh')
  if (meshOut) {
    const m = await page.evaluate(() => globalThis.Track.mesh())
    const positions = new Float32Array(new Uint8Array(Buffer.from(m.positions, 'base64')).buffer)
    const indices = new Uint32Array(new Uint8Array(Buffer.from(m.indices, 'base64')).buffer)
    await writeFile(meshOut, ply(positions, indices))
    summary.triangles = indices.length / 3
  }
  console.log(JSON.stringify(summary, null, 2))
  exitCode = 0
} finally {
  await app.close()
}
process.exit(exitCode)

function rowMajor(columnMajorPose) {
  const out = new Array(16)
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++) out[r * 4 + c] = columnMajorPose[c * 4 + r]
  return out
}

function ply(positions, indices) {
  const nv = positions.length / 3
  const nf = indices.length / 3
  const header = Buffer.from(
    `ply\nformat binary_little_endian 1.0\nelement vertex ${nv}\nproperty float x\nproperty float y\nproperty float z\n` +
      `element face ${nf}\nproperty list uchar int vertex_indices\nend_header\n`,
  )
  const faces = Buffer.alloc(nf * 13)
  for (let f = 0; f < nf; f++) {
    faces[f * 13] = 3
    faces.writeInt32LE(indices[f * 3], f * 13 + 1)
    faces.writeInt32LE(indices[f * 3 + 1], f * 13 + 5)
    faces.writeInt32LE(indices[f * 3 + 2], f * 13 + 9)
  }
  return Buffer.concat([
    header,
    Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength),
    faces,
  ])
}

async function bundle(entry, format) {
  const out = await build({
    configFile: false,
    logLevel: 'warn',
    build: {
      write: false,
      minify: false,
      target: format === 'iife' ? 'es2022' : 'node20',
      ...(format === 'iife'
        ? { lib: { entry, formats: ['iife'], name: 'Track' } }
        : { ssr: entry, rollupOptions: { output: { format: 'es' } } }),
    },
  })
  return (Array.isArray(out) ? out[0] : out).output[0].code
}

async function loadModule(entry) {
  const code = await bundle(entry, 'es')
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}
