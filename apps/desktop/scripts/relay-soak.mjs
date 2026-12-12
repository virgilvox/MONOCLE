// Streams the simulated depth sensor through the built app's sensor relay
// and checks the phase 2 exit criteria of docs/FUSION-PLAN.md: frames reach
// the page at the sensor's rate with none missed, and the recording reads
// back bit for bit.
//   pnpm --filter @monoclejs/desktop build
//   node apps/desktop/scripts/relay-soak.mjs [--seconds 300]
// The page checksums every frame it receives; the script decodes every
// recorded PNG and compares. Exits 1 when a check fails.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const at = process.argv.indexOf('--seconds')
const seconds = at >= 0 ? Number(process.argv[at + 1]) : 300

const userData = await mkdtemp(join(tmpdir(), 'monocle-relay-soak-'))
const app = await electron.launch({
  executablePath: electronPath,
  args: [appDir],
  env: {
    ...process.env,
    ELECTRON_RENDERER_URL: '',
    MONOCLE_USER_DATA: userData,
    // Keep the session folder past quit so the recording can be checked.
    MONOCLE_KEEP_SESSIONS: '1',
  },
})
let exitCode = 1
let recordingDir = null
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const result = await page.evaluate(async (seconds) => {
    const sums = {}
    let received = 0
    let missed = 0
    let last = null
    let firstAt = 0
    let lastAt = 0
    let maxGap = 0
    let maxLatency = 0
    let latencySum = 0
    let meta = null
    const relayEvents = []
    const unsubscribe = window.api.sensorRelay.onEvent((event) => {
      if (event.kind !== 'stats') relayEvents.push(event)
    })
    // The app hands this port to its fusion worker. Taking it first, in the
    // capture phase, keeps the frames on this page for checksumming.
    const claim = (event) => {
      if (event.source !== window || event.data?.type !== 'monocle:sensor-port') return
      event.stopImmediatePropagation()
      const port = event.ports[0]
      port.onmessage = ({ data }) => {
        if (data.type === 'meta') meta = data.meta
        if (data.type !== 'frame') return
        const f = data.frame
        const now = performance.now()
        if (received === 0) firstAt = now
        else maxGap = Math.max(maxGap, now - lastAt)
        lastAt = now
        received++
        if (last !== null && f.index > last + 1) missed += f.index - last - 1
        last = f.index
        const latency = Date.now() - f.hostTime * 1000
        latencySum += latency
        maxLatency = Math.max(maxLatency, latency)
        let sum = 0
        for (let i = 0; i < f.depth.length; i++) sum = (sum + f.depth[i] * (i + 1)) % 2147483647
        sums[f.index] = sum
      }
      port.start()
    }
    window.addEventListener('message', claim, { capture: true })
    const sessionId = await window.api.session.begin()
    await window.api.sensorRelay.start({ sensor: 'fake', sessionId })
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
    const stopped = await window.api.sensorRelay.stop()
    unsubscribe()
    return {
      meta,
      received,
      missed,
      // First frame to last, so the helper's startup does not count.
      elapsed: (lastAt - firstAt) / 1000,
      maxGapMs: maxGap,
      latencyMs: { mean: latencySum / Math.max(1, received), max: maxLatency },
      relay: stopped,
      errors: relayEvents.filter((e) => e.kind === 'error'),
      sums,
    }
  }, seconds)

  recordingDir = result.relay?.recording?.dir ?? null
  const fps = (result.received - 1) / result.elapsed
  const summary = {
    seconds: +result.elapsed.toFixed(1),
    received: result.received,
    missedOnTheWay: result.missed,
    fps: +fps.toFixed(2),
    longestGapMs: +result.maxGapMs.toFixed(1),
    latencyMs: { mean: +result.latencyMs.mean.toFixed(2), max: +result.latencyMs.max.toFixed(2) },
    relay: result.relay?.stats,
    recordedFrames: result.relay?.recording?.frames,
    errors: result.errors,
  }

  // Read the recording back and compare every frame with what the page got.
  let compared = 0
  let mismatched = 0
  if (recordingDir) {
    const lines = (await readFile(join(recordingDir, 'frames.jsonl'), 'utf8')).trim().split('\n')
    for (const line of lines) {
      const record = JSON.parse(line)
      const depth = readPng16(await readFile(join(recordingDir, record.file)))
      let sum = 0
      for (let i = 0; i < depth.length; i++) sum = (sum + depth[i] * (i + 1)) % 2147483647
      compared++
      if (result.sums[record.index] !== sum) mismatched++
    }
  }
  summary.recordingCompared = compared
  summary.recordingMismatched = mismatched
  console.log(JSON.stringify(summary, null, 2))

  const checks = [
    ['no relay errors', result.errors.length === 0],
    ['the sensor dropped nothing before the relay', result.relay?.stats.missed === 0],
    [
      'nothing lost between the relay and the page',
      result.received === result.relay?.stats.received &&
        result.missed === result.relay?.stats.missed,
    ],
    ['frames at the sensor rate (>= 29 fps)', fps >= 29],
    ['every frame recorded', result.relay?.recording?.frames === result.relay?.stats.received],
    ['the recording reads back bit for bit', compared === result.received && mismatched === 0],
  ]
  for (const [name, ok] of checks) console.log(`${ok ? 'pass' : 'FAIL'}  ${name}`)
  exitCode = checks.every(([, ok]) => ok) ? 0 : 1
} finally {
  await app.close()
  await rm(userData, { recursive: true, force: true })
  // The session root is the folder above frames/.
  if (recordingDir) await rm(join(recordingDir, '..', '..'), { recursive: true, force: true })
}
process.exit(exitCode)

/** Decode a 16-bit greyscale PNG with the Up filter, as the recorder writes it. */
function readPng16(png) {
  let offset = 8
  let width = 0
  let height = 0
  const idat = []
  while (offset < png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('latin1', offset + 4, offset + 8)
    const body = png.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
    } else if (type === 'IDAT') idat.push(body)
    offset += 12 + length
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * 2
  const out = new Uint16Array(width * height)
  const prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    if (raw[y * (stride + 1)] !== 2) throw new Error('expected the Up filter')
    for (let i = 0; i < stride; i++) prev[i] = (row[i] + prev[i]) & 0xff
    for (let x = 0; x < width; x++) out[y * width + x] = prev.readUInt16BE(x * 2)
  }
  return out
}
