// Fuses a depth recording on the GPU with the poses it carries, in the
// Chromium the app ships, and writes the surface as a PLY mesh. Reads the
// sensor relay's recording format, with each frame's `pose` (camera to world,
// row-major) and optional `k` (that frame's fx, fy, cx, cy), as written by
// scripts/public-data/convert.py.
//
//   node apps/desktop/scripts/fuse-recording.mjs RECORDING_DIR OUT.ply
//     [--voxel 0.002]               voxel edge, metres
//     [--box x0,y0,z0,x1,y1,z1]     the volume, world frame; else fitted to the depth
//     [--turntable R,MIN,MAX]       crop every frame to the cylinder above the
//                                   platter (recording.json's turntable axis)
//     [--max-depth 3] [--every 1]
//
// Prints frames fused, timings and the mesh size as JSON.
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { build } from 'vite'

const here = dirname(fileURLToPath(import.meta.url))
const [recordingDir, outPath, ...rest] = process.argv.slice(2)
if (!recordingDir || !outPath) {
  console.error('usage: fuse-recording.mjs RECORDING_DIR OUT.ply [options]')
  process.exit(2)
}
const option = (name, fallback) => {
  const at = rest.indexOf(`--${name}`)
  return at >= 0 ? rest[at + 1] : fallback
}
const voxel = Number(option('voxel', '0.002'))
const maxDepth = Number(option('max-depth', '3'))
const every = Number(option('every', '1'))
const turntable = option('turntable', null)?.split(',').map(Number) ?? null
const boxOption = option('box', null)?.split(',').map(Number) ?? null

/**
 * Keep every `n`th posed frame of each camera. A rig recording interleaves
 * its cameras line by line, so counting raw lines would keep one camera only.
 */
function everyNthPerCamera(n) {
  const seen = new Map()
  return (record) => {
    if (!record.pose) return false
    const key = record.camera ?? ''
    const count = seen.get(key) ?? 0
    seen.set(key, count + 1)
    return count % n === 0
  }
}

const { decodePng16 } = await loadModule(join(here, '../src/main/sensorRelay/png16.ts'))
const manifest = JSON.parse(await readFile(join(recordingDir, 'recording.json'), 'utf8'))
const records = (await readFile(join(recordingDir, 'frames.jsonl'), 'utf8'))
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
  .filter(everyNthPerCamera(every))
const sensor = manifest.sensor
const camera = {
  fx: sensor.k[0][0],
  fy: sensor.k[1][1],
  cx: sensor.k[0][2],
  cy: sensor.k[1][2],
  width: sensor.width,
  height: sensor.height,
}
const frameK = (record) =>
  record.k
    ? {
        fx: record.k[0],
        fy: record.k[1],
        cx: record.k[2],
        cy: record.k[3],
        width: camera.width,
        height: camera.height,
      }
    : camera

async function depthOf(record) {
  const image = decodePng16(await readFile(join(recordingDir, record.file)))
  return image.data
}

// The volume: given, the turntable's cylinder, or the bulk of the depth.
let box = boxOption
if (!box && turntable) {
  const { axis, platter } = manifest.turntable
  if (Math.abs(axis[2]) < 0.99) throw new Error('--turntable expects the axis along world z')
  const [r, , top] = turntable
  box = [
    platter[0] - r,
    platter[1] - r,
    platter[2],
    platter[0] + r,
    platter[1] + r,
    platter[2] + top,
  ]
}
if (!box) box = await fitBox()
const dims = box.slice(0, 3).map((lo, i) => Math.ceil((box[i + 3] - lo) / voxel))
if (dims[0] * dims[1] * dims[2] > 48e6) {
  throw new Error(`a ${dims.join('x')} grid is too large; raise --voxel`)
}
const grid = { origin: box.slice(0, 3), voxelSize: voxel, dims }

const code = await bundle(join(here, 'gpu-harness/fusionEntry.ts'), 'iife')
const app = await electron.launch({
  executablePath: electronPath,
  args: [join(here, 'gpu-harness/main.cjs')],
})
let exitCode = 1
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.addScriptTag({ content: code })
  const ready = await page.evaluate(
    async ({ grid, camera, maxDepth, voxel }) => {
      const lib = globalThis.MonocleFusion
      const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
      if (!adapter) return 'no WebGPU adapter'
      const device = await adapter.requestDevice({
        requiredLimits: {
          maxBufferSize: adapter.limits.maxBufferSize,
          maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
        },
      })
      globalThis.errors = []
      device.addEventListener('uncapturederror', (e) => globalThis.errors.push(e.error.message))
      globalThis.engine = await lib.GpuFusion.create(device, {
        grid,
        camera,
        depth: { ...lib.DEFAULT_DEPTH_INPUT, maxDepth },
        fuse: { ...lib.DEFAULT_INTEGRATE_OPTIONS, truncation: Math.max(0.004, 5 * voxel) },
      })
      globalThis.device = device
      return 'ok'
    },
    { grid, camera, maxDepth, voxel },
  )
  if (ready !== 'ok') throw new Error(ready)

  const started = performance.now()
  for (const record of records) {
    const raw = await depthOf(record)
    const pose = columnMajor(record.pose)
    const crop = turntable ? cropFor(pose, turntable) : null
    await page.evaluate(
      ({ raw, pose, crop, k }) => {
        const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))
        globalThis.engine.integrate(
          new Uint16Array(bytes.buffer),
          Float64Array.from(pose),
          crop ?? undefined,
          k,
        )
      },
      {
        raw: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('base64'),
        pose,
        crop,
        k: frameK(record),
      },
    )
  }
  const mesh = await page.evaluate(async () => {
    await globalThis.device.queue.onSubmittedWorkDone()
    const t = performance.now()
    const m = await globalThis.engine.extractMesh({ minWeight: 1 })
    const b64 = (a) => {
      const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
      let s = ''
      for (let i = 0; i < bytes.length; i += 0x8000)
        s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      return btoa(s)
    }
    return {
      positions: b64(m.positions),
      indices: b64(m.indices),
      ms: performance.now() - t,
      errors: globalThis.errors,
    }
  })
  if (mesh.errors.length) throw new Error(`GPU errors: ${mesh.errors.join('; ')}`)
  const positions = new Float32Array(new Uint8Array(Buffer.from(mesh.positions, 'base64')).buffer)
  const indices = new Uint32Array(new Uint8Array(Buffer.from(mesh.indices, 'base64')).buffer)
  await writeFile(outPath, ply(positions, indices))
  console.log(
    JSON.stringify(
      {
        recording: manifest.source ?? recordingDir,
        frames: records.length,
        grid: { dims, voxel, box },
        fuseSeconds: +((performance.now() - started) / 1000).toFixed(1),
        meshMs: Math.round(mesh.ms),
        vertices: positions.length / 3,
        triangles: indices.length / 3,
        out: outPath,
      },
      null,
      2,
    ),
  )
  exitCode = 0
} finally {
  await app.close()
}
process.exit(exitCode)

function columnMajor(rowMajor) {
  const m = new Array(16)
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) m[c * 4 + r] = rowMajor[r * 4 + c]
  return m
}

/** The turntable crop in this frame's camera coordinates. */
function cropFor(pose, [radius, minHeight, maxHeight]) {
  const { axis, platter } = manifest.turntable
  // pose is camera to world, column-major: R = upper 3x3, t = column 3.
  const R = (r, c) => pose[c * 4 + r]
  const t = [pose[12], pose[13], pose[14]]
  const d = [platter[0] - t[0], platter[1] - t[1], platter[2] - t[2]]
  const toCamera = (v) => [0, 1, 2].map((c) => R(0, c) * v[0] + R(1, c) * v[1] + R(2, c) * v[2])
  return {
    axis: { axis: toCamera(axis), point: toCamera(d), direction: 1 },
    cylinder: { radius, minHeight, maxHeight },
  }
}

/** The 2nd to 98th percentile of the depth's world points, with a margin. */
async function fitBox() {
  const xs = [[], [], []]
  const step = Math.max(1, Math.floor(records.length / 40))
  for (let i = 0; i < records.length; i += step) {
    const record = records[i]
    const depth = await depthOf(record)
    const k = frameK(record)
    const p = record.pose
    for (let v = 0; v < camera.height; v += 8) {
      for (let u = 0; u < camera.width; u += 8) {
        const z = depth[v * camera.width + u] / 1000
        if (!(z > 0.3 && z < maxDepth)) continue
        const x = ((u - k.cx) / k.fx) * z
        const y = ((v - k.cy) / k.fy) * z
        for (let a = 0; a < 3; a++)
          xs[a].push(p[a * 4] * x + p[a * 4 + 1] * y + p[a * 4 + 2] * z + p[a * 4 + 3])
      }
    }
  }
  const lo = []
  const hi = []
  for (const values of xs) {
    values.sort((a, b) => a - b)
    lo.push(values[Math.floor(values.length * 0.02)] - 0.05)
    hi.push(values[Math.floor(values.length * 0.98)] + 0.05)
  }
  return [...lo, ...hi]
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
        ? { lib: { entry, formats: ['iife'], name: 'MonocleFusion' } }
        : { ssr: entry, rollupOptions: { output: { format: 'es' } } }),
    },
  })
  return (Array.isArray(out) ? out[0] : out).output[0].code
}

async function loadModule(entry) {
  const code = await bundle(entry, 'es')
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
}
