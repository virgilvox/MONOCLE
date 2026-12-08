// Measure in-renderer live depth inference on this machine (WebGPU, or the wasm
// fallback when no adapter is available) by driving the built app with a fake
// camera and reading the Live depth view's own timing readout. This is the
// renderer column of the Phase 1 compute benchmark (docs/baseline/compute.md);
// the sidecar columns come from `python -m monocle_eval bench`.
//
// Build first (pnpm --filter @monoclejs/desktop build), then:
//   node scripts/bench-live-depth.mjs [seconds]
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const seconds = Number(process.argv[2] ?? 20)

const app = await electron.launch({
  executablePath: electronPath,
  args: [
    appDir,
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--enable-unsafe-webgpu',
  ],
  env: { ...process.env, ELECTRON_RENDERER_URL: '' },
})

try {
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.getByRole('button', { name: /start camera/i }).click({ timeout: 10000 })
  await page.getByRole('tab', { name: 'Live depth' }).click({ timeout: 10000 })
  const stats = page.locator('.live-depth__stats')
  await stats.waitFor({ timeout: 60000 })
  const samples = []
  for (let elapsed = 0; elapsed < seconds; elapsed += 1) {
    await page.waitForTimeout(1000)
    samples.push(await stats.textContent())
  }
  // The readout is already a rolling median; report the last few seconds so the
  // number reflects a warmed-up pipeline.
  console.log(samples.slice(-5).join('\n'))
} finally {
  await app.close()
}
