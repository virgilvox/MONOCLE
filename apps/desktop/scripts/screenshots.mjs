// Capture README screenshots by driving the built Electron app with Playwright.
// Deterministic: uses a fake camera and the synthetic reconstruction, so it needs
// no real webcam or model. Build first:
//   pnpm build:libs && pnpm --filter @monoclejs/desktop build
// then: pnpm --filter @monoclejs/desktop screenshots
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'

const here = dirname(fileURLToPath(import.meta.url))
const appDir = join(here, '..')
const root = join(appDir, '..', '..')
const outDir = join(root, 'docs', 'screenshots')
await mkdir(outDir, { recursive: true })
// A fresh data folder: the run starts at the first-launch setup and leaves the
// user's own settings alone (see MONOCLE_USER_DATA in src/main/index.ts).
const userData = await mkdtemp(join(tmpdir(), 'monocle-shots-'))

const app = await electron.launch({
  executablePath: electronPath,
  args: [
    appDir,
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--enable-unsafe-webgpu',
  ],
  env: { ...process.env, ELECTRON_RENDERER_URL: '', MONOCLE_USER_DATA: userData },
})

const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')
await page.waitForTimeout(1500)

async function shot(name) {
  // Show the top of the sidebar (the workflow stepper and preset cards) rather
  // than wherever a prior interaction left it scrolled.
  await page.evaluate(() => document.querySelector('.sidebar')?.scrollTo({ top: 0 }))
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(outDir, name) })
  console.log('captured', name)
}

async function step(label, fn) {
  try {
    await fn()
  } catch (error) {
    console.log('skip', label, '-', String(error.message).split('\n')[0])
  }
}

const tab = (name) => page.getByRole('tab', { name, exact: false })

// The first launch asks what the user scans with and how.
await shot('00-setup.png')
await step('finish setup', () =>
  page.getByRole('button', { name: /start scanning/i }).click({ timeout: 6000 }),
)

// Finishing setup starts the camera; start it here only if that did not.
await step('start camera', async () => {
  await page.waitForTimeout(1500)
  const start = page.getByRole('button', { name: /start camera/i })
  if (await start.isVisible()) await start.click({ timeout: 6000 })
  await page.waitForTimeout(2500)
})

await step('wait for engine ready', () =>
  page.getByText('Ready', { exact: false }).first().waitFor({ timeout: 45000 }),
)
// The synthetic pipeline test is a button in Settings, under Advanced; it runs
// the synthetic backend as a one-shot without touching the preset.
await step('run synthetic test', async () => {
  await page.getByRole('button', { name: /settings/i }).click({ timeout: 6000 })
  await page.getByRole('button', { name: /advanced/i }).click({ timeout: 6000 })
  await page.getByRole('button', { name: /run synthetic test/i }).click({ timeout: 6000 })
  // Done when the result offers New scan and the progress row is gone.
  await page.getByRole('button', { name: /new scan/i }).waitFor({ timeout: 30000 })
  await page.getByRole('button', { name: /cancel/i }).waitFor({ state: 'detached', timeout: 30000 })
})

// Hero: the reconstructed mesh in the 3D preview.
await step('open 3D preview', async () => {
  await tab('3D').click({ timeout: 5000 })
  await page.waitForTimeout(2500)
})
await shot('01-preview.png')

// The Scan step with a live camera feed: New scan leaves the result behind.
await step('open camera tab', async () => {
  await page.getByRole('button', { name: /new scan/i }).click({ timeout: 5000 })
  await tab('Camera').click({ timeout: 5000 })
  await page.waitForTimeout(1500)
})
await shot('02-camera.png')

// The realtime depth preview.
await step('open live depth tab', async () => {
  await tab('Depth').click({ timeout: 5000 })
  await page.waitForTimeout(13000)
})
await shot('03-live-depth.png')

// The Ciclop scanner, with the simulated board standing in for the hardware
// (see CiclopBoard.vue: the flag shows Simulate a board in a packaged build).
await step('ciclop', async () => {
  await page.evaluate(() => localStorage.setItem('monocle.ciclop.simulate', '1'))
  await page.reload()
  await page.waitForTimeout(2000)
  await tab('Camera').click({ timeout: 5000 })
  await page.getByRole('button', { name: /^change$/i }).click({ timeout: 5000 })
  await page.getByRole('radio', { name: /ciclop/i }).click({ timeout: 5000 })
  await page.getByRole('radio', { name: /turntable with ai depth/i }).click({ timeout: 5000 })
  await page.getByRole('button', { name: /^(done|start scanning)$/i }).click({ timeout: 5000 })
  await page.getByRole('button', { name: /simulate a board/i }).click({ timeout: 5000 })
  await page.getByText(/simulated board/i).waitFor({ timeout: 10000 })
  const start = page.getByRole('button', { name: /^start camera$/i })
  if (await start.isVisible()) await start.click()
  await page.waitForTimeout(1500)
})
await shot('04-ciclop.png')

await app.close()
await rm(userData, { recursive: true, force: true })
console.log('done')
