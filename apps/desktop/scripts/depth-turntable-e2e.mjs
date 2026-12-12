// Runs the depth turntable scan (docs/FUSION-PLAN.md, phase 3) end to end in
// the built app, with no hardware: a simulated Ciclop board and the simulated
// depth sensor's turntable scene, whose object turns to each commanded angle.
//   pnpm --filter @monoclejs/desktop build
//   node apps/desktop/scripts/depth-turntable-e2e.mjs [--stops 60] [--shot out.png]
// It calibrates, scans, builds the model, then measures the surface the
// fusion worker made against the scene's exact shape
// (sidecar/monocle_sidecar/sensors/fake_turntable.py). Exits 1 when a check
// fails. Needs the sidecar's Python environment; uses the GPU when there is one.
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const option = (name, fallback) => {
  const at = process.argv.indexOf(name)
  return at >= 0 ? process.argv[at + 1] : fallback
}
const stops = Number(option('--stops', '60'))
const shotPath = option('--shot', null)

// The scene, in the camera frame at angle 0 (x right, y down, z forward), as
// fake_turntable.py builds it. Keep the two in step.
const PITCH = (20 * Math.PI) / 180
const CENTRE = [0, 0.13, 0.76]
const UP = [0, -Math.cos(PITCH), -Math.sin(PITCH)]
const B_AXIS = [0, -Math.sin(PITCH), Math.cos(PITCH)]
const BOX_CENTRE = [0, 0.06, 0]
const BOX_HALF = [0.06, 0.06, 0.02]
const BALL_CENTRE = [0.03, 0.15, 0.01]
const BALL_RADIUS = 0.035
const PLATFORM_RADIUS = 0.1

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** Distance from a camera-frame point to the object's surface, the platform
 * top included (the crop keeps a sliver of it). */
function distanceToScene(p) {
  const rel = [p[0] - CENTRE[0], p[1] - CENTRE[1], p[2] - CENTRE[2]]
  const q = [rel[0], dot(rel, UP), dot(rel, B_AXIS)]
  const d = q.map((v, i) => Math.abs(v - BOX_CENTRE[i]) - BOX_HALF[i])
  const outside = Math.hypot(...d.map((v) => Math.max(v, 0)))
  const box = outside + Math.min(Math.max(d[0], d[1], d[2]), 0)
  const ball =
    Math.hypot(q[0] - BALL_CENTRE[0], q[1] - BALL_CENTRE[1], q[2] - BALL_CENTRE[2]) - BALL_RADIUS
  const r = Math.hypot(q[0], q[2])
  const disc = r <= PLATFORM_RADIUS ? Math.abs(q[1]) : Math.hypot(r - PLATFORM_RADIUS, q[1])
  return Math.min(Math.abs(Math.min(box, ball)), disc)
}

/** Vertices of a binary little-endian PLY with float x, y, z first. */
function plyVertices(bytes) {
  const end = bytes.indexOf('end_header\n')
  const header = bytes.subarray(0, end).toString('latin1')
  const count = Number(/element vertex (\d+)/.exec(header)?.[1] ?? 0)
  const props = header.split('\n').filter((line) => line.startsWith('property ')).length
  const faces = Number(/element face (\d+)/.exec(header)?.[1] ?? 0)
  const body = bytes.subarray(end + 'end_header\n'.length)
  // fused-mesh.ply has exactly three float properties per vertex.
  if (props < 3) throw new Error('the PLY has no vertex positions')
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
  const out = []
  for (let i = 0; i < count; i++) {
    out.push([
      view.getFloat32(i * 12, true),
      view.getFloat32(i * 12 + 4, true),
      view.getFloat32(i * 12 + 8, true),
    ])
  }
  return { vertices: out, faces }
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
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
  await page.evaluate(() => {
    localStorage.setItem('monocle.ciclop.simulate', '1')
    localStorage.setItem('monocle.depth.simulate', '1')
  })
  await page.reload()
  await page.waitForLoadState('domcontentloaded')

  const button = (name) => page.getByRole('button', { name })
  const alert = page.getByRole('alert')

  await page
    .getByRole('radio', { name: /ciclop/i })
    .first()
    .click({ timeout: 15000 })
  await page.getByRole('radio', { name: /depth camera on the turntable/i }).click()
  await button(/^(done|start scanning)$/i).click()
  await button(/simulate a board/i).click({ timeout: 10000 })
  await page.getByText(/simulated board/i).waitFor({ timeout: 10000 })
  await timed('depth camera started', async () => {
    await button(/use a simulated depth camera/i).click()
    await button(/stop the depth camera/i).waitFor({ timeout: 30000 })
  })

  await timed('calibrated', async () => {
    await button(/^calibrate$/i).click()
    await Promise.race([
      page.getByText(/^Calibrated on/).waitFor({ timeout: 120000 }),
      alert
        .first()
        .waitFor({ timeout: 120000 })
        .then(async () => {
          throw new Error(`calibration failed: ${await alert.first().textContent()}`)
        }),
    ])
  })
  const summary = await page.getByText(/^Calibrated on/).textContent()
  const rms = Number(/fit to ([\d.]+) mm/.exec(summary ?? '')?.[1])
  check('calibration fit', rms <= 3, `${rms} mm`)

  await page.getByRole('radio', { name: `${stops} stops` }).click()
  await timed(`scanned ${stops} stops`, async () => {
    await button(/^start scan$/i).click()
    await Promise.race([
      button(/build the 3d model/i).waitFor({ timeout: 600000 }),
      page
        .getByText(/^The scan stopped/)
        .waitFor({ timeout: 600000 })
        .then(async () => {
          throw new Error(await page.getByText(/^The scan stopped/).textContent())
        }),
    ])
  })
  if (shotPath) await page.screenshot({ path: shotPath })

  await timed('model built', async () => {
    await button(/build the 3d model/i).click({ timeout: 120000 })
    await button(/new scan/i).waitFor({ timeout: 600000 })
  })

  const session = await findSession(appTmp)
  const record = JSON.parse(await readFile(join(session, 'frames/depth-turntable.json'), 'utf8'))
  check('fused on the GPU', record.engine === 'gpu', record.engine)
  check(
    'every stop fused',
    record.stops.length === stops && record.stops.every((s) => s.fused),
    `${record.stops.filter((s) => s.fused).length} of ${stops}`,
  )
  const minValid = Math.min(...record.stops.map((s) => s.valid))
  check('every stop saw the object', minValid >= 0.05, minValid.toFixed(3))

  const { vertices, faces } = plyVertices(await readFile(join(session, 'frames/fused-mesh.ply')))
  check('surface fused', faces > 5000, `${vertices.length} vertices, ${faces} triangles`)
  const errors = vertices.map(distanceToScene)
  const median = percentile(errors, 0.5) * 1000
  const p95 = percentile(errors, 0.95) * 1000
  check('surface error, median', median <= 1.5, `${median.toFixed(2)} mm`)
  check('surface error, 95th percentile', p95 <= 4, `${p95.toFixed(2)} mm`)
  // The ball's top is the highest point: 18.5 cm above the platform.
  const heights = vertices.map((p) =>
    dot([p[0] - CENTRE[0], p[1] - CENTRE[1], p[2] - CENTRE[2]], UP),
  )
  const top = Math.max(...heights) * 1000
  check('height', Math.abs(top - 185) <= 4, `${top.toFixed(1)} mm`)

  const outputs = await readdir(join(session, 'output'))
  const meshes = outputs.filter((name) => /\.(ply|obj|glb|stl)$/i.test(name))
  check('model exported', meshes.length > 0, meshes.join(', ') || 'nothing')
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
