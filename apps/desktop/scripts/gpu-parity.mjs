// Checks the WebGPU fusion kernels against the CPU reference inside Electron's
// Chromium (CI runners have no GPU, so this runs on a dev machine):
//   node apps/desktop/scripts/gpu-parity.mjs [--bench] [--dims 128]
// Exits 1 when any check fails. --bench also times integrate, preview and
// meshing at 256^3 with a 640x480 frame.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { build } from 'vite'

const here = dirname(fileURLToPath(import.meta.url))
const entry = join(here, '../../../packages/fusion/src/gpu/index.ts')
const args = process.argv.slice(2)
const bench = args.includes('--bench')
const dimsAt = args.indexOf('--dims')
const dims = dimsAt >= 0 ? Number(args[dimsAt + 1]) : 128

const bundled = await build({
  configFile: false,
  logLevel: 'warn',
  build: {
    write: false,
    minify: false,
    target: 'es2022',
    lib: { entry, formats: ['iife'], name: 'MonocleFusionGpu' },
  },
})
const code = (Array.isArray(bundled) ? bundled[0] : bundled).output[0].code

const app = await electron.launch({
  executablePath: electronPath,
  args: [join(here, 'gpu-harness/main.cjs')],
})
let exitCode = 1
try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.addScriptTag({ content: code })
  const result = await page.evaluate(
    async ({ bench, dims }) => {
      const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
      if (!adapter) return { error: 'no WebGPU adapter' }
      const limits = adapter.limits
      const device = await adapter.requestDevice({
        requiredLimits: {
          maxBufferSize: limits.maxBufferSize,
          maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize,
        },
      })
      const errors = []
      device.addEventListener('uncapturederror', (event) => errors.push(event.error.message))
      const lib = globalThis.MonocleFusionGpu
      try {
        const selfTest = await lib.runGpuSelfTest(device, { dims })
        const timing = bench ? await lib.benchGpuFusion(device) : null
        await device.queue.onSubmittedWorkDone()
        const info = adapter.info
        return {
          adapter: info ? `${info.vendor} ${info.architecture} ${info.description}`.trim() : null,
          selfTest,
          bench: timing,
          errors,
        }
      } catch (error) {
        return { error: String(error?.message ?? error), errors }
      }
    },
    { bench, dims },
  )
  console.log(JSON.stringify(result, null, 2))
  if (result.error || result.errors?.length) {
    console.error('GPU errors:', result.error ?? '', ...(result.errors ?? []))
  } else {
    for (const c of result.selfTest.checks) {
      console.log(`${c.passed ? 'pass' : 'FAIL'}  ${c.name}: ${c.value} (limit ${c.limit})`)
    }
    exitCode = result.selfTest.passed ? 0 : 1
  }
} finally {
  await app.close()
}
process.exit(exitCode)
