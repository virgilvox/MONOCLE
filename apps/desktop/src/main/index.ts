import { existsSync } from 'node:fs'
import { release } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  MessageChannelMain,
  net,
  powerSaveBlocker,
  protocol,
  utilityProcess,
} from 'electron'
import { Channel } from '../shared/ipc'
import type { SimulatedScene } from '../shared/sensorRelay'
import { Da3Pack } from './da3/pack'
import { registerIpc } from './ipc'
import { installPermissionHandler } from './permissions'
import { disableBluetoothSerial, installSerialSupport } from './serial'
import { resolvePython } from './python'
import { helperLaunch, type SensorSource } from './sensorRelay/helper'
import { type RelayChild, SensorRelayHost } from './sensorRelay/relayHost'
import type { SessionManager } from './session'
import { SidecarSupervisor } from './sidecar'
import { guardQuit, guardWindowClose } from './unsavedWork'
import { registerUpdater } from './updater'
import { APP_SCHEME, applyContentSecurityPolicy, createMainWindow } from './window'

// Automated runs (screenshots, UI probes) pass their own data folder so they
// start from a first launch and never touch the user's settings or DA3 pack.
// Only honored in development: a shipped app always uses its own folder.
if (!app.isPackaged && process.env.MONOCLE_USER_DATA) {
  app.setPath('userData', process.env.MONOCLE_USER_DATA)
}

disableBluetoothSerial()

// Register the app:// scheme as a standard, secure, fetch-capable origin. This
// must run before the app is ready. In a packaged build the renderer is served
// from app:// so the live-depth worker's absolute fetches (/models/...) and ort
// wasm paths resolve against the renderer root; file:// cannot fetch and has no
// usable origin.
protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
])

// In a packaged build the sidecar and the bundled interpreter are copied into
// Resources; in dev they live under the repo. The bundled interpreter, when
// present, lets a shipped build reconstruct without any local Python setup.
const sidecarDir = app.isPackaged
  ? join(process.resourcesPath, 'sidecar')
  : join(app.getAppPath(), '..', '..', 'sidecar')
const bundledDir = app.isPackaged
  ? join(process.resourcesPath, 'python')
  : join(app.getAppPath(), 'resources', 'python')

const python = resolvePython({ sidecarDir, bundledDir, isPackaged: app.isPackaged })

// Point the sidecar at the bundled Depth Anything V2 ONNX when present, so it
// never reaches out to Hugging Face at scan time. When absent (a dev tree that
// has not run bundle:python) the sidecar falls back to its own HF download, which
// on a dev box hits the existing cache.
const modelsDir = app.isPackaged
  ? join(process.resourcesPath, 'models')
  : join(app.getAppPath(), 'resources', 'models')
const da2Model = join(modelsDir, 'depth-anything-v2-small.onnx')
const isnetModel = join(modelsDir, 'isnet.onnx')
const da3Ckpt = join(modelsDir, 'da3-base')
const sidecarEnv: NodeJS.ProcessEnv = {}
if (existsSync(da2Model)) sidecarEnv.MONOCLE_DA2_ONNX = da2Model
// The object mask model, for the same reason: the default scan masks every frame.
if (existsSync(isnetModel)) sidecarEnv.MONOCLE_ISNET_ONNX = isnetModel
// The DA3 multi-view checkpoint is a directory (config.json + model.safetensors)
// that from_pretrained loads locally; only wire it when actually bundled (the
// lean default installer does not bundle it; the DA3 pack supplies it instead).
if (existsSync(join(da3Ckpt, 'model.safetensors'))) sidecarEnv.MONOCLE_DA3_CKPT = da3Ckpt
// The Object Capture helper (macOS builds only) for the Photogrammetry method;
// without it the sidecar's COLMAP engine runs instead.
const objcap = app.isPackaged
  ? join(process.resourcesPath, 'bin', 'objcap')
  : join(app.getAppPath(), 'resources', 'bin', 'objcap')
if (existsSync(objcap)) sidecarEnv.MONOCLE_OBJCAP_PATH = objcap
// The OpenNI2 runtime for live depth cameras (macOS on Apple Silicon builds
// only). Without it the sidecar looks in its dev build folder and, failing
// that, reports live depth as unavailable.
const openni2 = app.isPackaged
  ? join(process.resourcesPath, 'openni2')
  : join(app.getAppPath(), 'resources', 'openni2')
if (existsSync(join(openni2, 'libOpenNI2.dylib'))) sidecarEnv.MONOCLE_OPENNI2_DIR = openni2

// The optional Depth Anything 3 pack lives in writable app-data, installed on
// demand. When present the sidecar appends it to its import path and MONOCLE_DA3_CKPT points at
// its weights; when absent it contributes nothing.
const da3Pack = new Da3Pack(join(app.getPath('userData'), 'da3'), python.path, sidecarDir, {
  platform: process.platform,
  arch: process.arch,
  release: release(),
})

// The supervisor's extra env is a function so every (re)launch re-reads the pack
// state: installing DA3 then restarting the sidecar makes torch visible without
// an app relaunch.
const supervisor = new SidecarSupervisor(
  sidecarDir,
  python.path,
  () => ({
    ...sidecarEnv,
    ...da3Pack.env(process.env),
  }),
  python.source,
)
let sessions: SessionManager | null = null

// The depth sensor relay runs as a utility process built beside this file.
const relayHost = new SensorRelayHost(
  join(__dirname, 'relay.js'),
  {
    fork: (entry) =>
      utilityProcess.fork(entry, [], {
        serviceName: 'MONOCLE sensor relay',
      }) as unknown as RelayChild,
    channel: () => new MessageChannelMain(),
    keepAwake: () => {
      const id = powerSaveBlocker.start('prevent-app-suspension')
      return () => powerSaveBlocker.stop(id)
    },
  },
  Channel.EventSensorPort,
)
// A test hook, like MONOCLE_USER_DATA: the simulated depth camera plays this
// recording (scripts/depth-handheld-e2e.mjs).
const replayDir = (!app.isPackaged && process.env.MONOCLE_REPLAY_DIR) || undefined
const relayLaunch = (sensor: SensorSource, uri?: string, scene?: SimulatedScene) =>
  helperLaunch(
    python,
    sidecarDir,
    { sensor, uri, scene, replayDir },
    { ...process.env, ...sidecarEnv },
  )

app.whenReady().then(() => {
  registerAppProtocol()
  installPermissionHandler()
  installSerialSupport()
  applyContentSecurityPolicy()
  sessions = registerIpc(supervisor, da3Pack, { host: relayHost, launch: relayLaunch })
  guardWindowClose(createMainWindow())
  // Check for app updates once the window exists, so the updater's events have
  // a renderer to reach. No-ops in dev and never installs on its own.
  registerUpdater()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) guardWindowClose(createMainWindow())
  })
})

// Serve the packaged renderer over app:// from the out/renderer directory, so
// the renderer has a real secure origin and absolute-path fetches work.
function registerAppProtocol(): void {
  const rendererRoot = resolve(join(__dirname, '../renderer'))
  protocol.handle(APP_SCHEME, (request) => {
    const { pathname } = new URL(request.url)
    const requested = pathname === '/' ? 'index.html' : decodeURIComponent(pathname)
    const filePath = resolve(join(rendererRoot, requested))
    // Contain every request under the renderer root: a crafted app:// URL with
    // ../ segments must not escape to read arbitrary local files.
    const rel = relative(rendererRoot, filePath)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      return new Response(null, { status: 404 })
    }
    return net.fetch(pathToFileURL(filePath).toString())
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Quitting (and so installing an update) with an unsaved scan asks first:
// will-quit below deletes the session folders.
guardQuit()

// Never orphan the sidecar (it can hold a multi-gigabyte model in memory) and
// never leave capture temp dirs behind. A depth recording is closed first
// (the relay drains its queue), or the session folder would be deleted under it.
let relayClosed = false
app.on('will-quit', (event) => {
  if (relayHost.active && !relayClosed) {
    event.preventDefault()
    relayClosed = true
    void relayHost.stop().finally(() => app.quit())
    return
  }
  void supervisor.stop()
  for (const kept of sessions?.cleanupAll() ?? []) {
    console.log(`kept capture session ${kept}`)
  }
})
