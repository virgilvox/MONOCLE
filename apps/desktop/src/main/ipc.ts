import { randomUUID } from 'node:crypto'
import { copyFile, cp, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { app, BrowserWindow, dialog, shell } from 'electron'
import {
  Channel,
  type ChosenMedia,
  type ExportArtifactRequest,
  type ImportMediaRequest,
  type ImportMediaResult,
  isMediaKind,
  type CiclopCalibrateRequest,
  type LiveReconstructRequest,
  type ReadArtifactRequest,
  type ReconstructRequest,
  type SaveFileRequest,
  type StageFrameRequest,
} from '../shared/ipc'
import { isJobKindList, tagError } from '../shared/jobs'
import type { Da3Pack } from './da3/pack'
import { depthStageRequest, depthStreamParams } from './depthParams'
import { saveObjWithMaterial } from './objExport'
import { setUnsavedWork } from './unsavedWork'
import { handleTrusted } from './ipcGuard'
import { assertUnderTmp } from './paths'
import { requestCameraAccess } from './permissions'
import { isStagedKind, SessionManager } from './session'
import type { SidecarSupervisor } from './sidecar'
import type { HelperLaunch, SensorSource } from './sensorRelay/helper'
import { registerSensorRelayIpc } from './sensorRelay/ipc'
import type { SensorRelayHost } from './sensorRelay/relayHost'

/**
 * Register every IPC handler and wire supervisor events out to the renderer.
 * Returns the SessionManager so the caller can clean up temp dirs on quit.
 */
export function registerIpc(
  supervisor: SidecarSupervisor,
  da3Pack: Da3Pack,
  relay: { host: SensorRelayHost; launch(sensor: SensorSource, uri?: string): HelperLaunch },
): SessionManager {
  const sessions = new SessionManager(process.env.MONOCLE_KEEP_SESSIONS === '1')
  registerSensorRelayIpc({ ...relay, sessions, supervisor })
  // Maps an opaque token to a dialog-approved media path. The renderer only ever
  // sees the token, so it cannot ask the sidecar to read an arbitrary file.
  const approvedMedia = new Map<string, string>()
  // Paths this process wrote at the user's request. Reveal only shows these, so
  // the renderer cannot use it to probe whether arbitrary files exist.
  const savedPaths = new Set<string>()

  handleTrusted(Channel.AppInfo, () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
  }))

  handleTrusted(Channel.CameraAccess, () => requestCameraAccess())

  handleTrusted(Channel.SidecarStatus, () => supervisor.getStatus())
  handleTrusted(Channel.SidecarStart, () => supervisor.start())
  handleTrusted(Channel.SidecarStop, () => supervisor.stop())
  handleTrusted(Channel.SidecarListBackends, () => supervisor.listBackends())
  handleTrusted(Channel.SidecarDevice, () => supervisor.getDevice())

  handleTrusted(Channel.SessionBegin, async () => {
    const session = await sessions.createSession()
    return session.sessionId
  })

  handleTrusted(Channel.SessionStageFrame, (_event, request: StageFrameRequest) => {
    const kind = request.kind ?? 'frame'
    if (!isStagedKind(kind)) throw new Error(`stageFrame cannot stage ${String(kind)}`)
    return sessions.stageFrame(request.sessionId, request.data, kind)
  })

  handleTrusted(Channel.SessionEnd, (_event, sessionId: string) => sessions.endSession(sessionId))
  handleTrusted(Channel.SessionDiscard, (_event, sessionId: string) => sessions.discard(sessionId))

  handleTrusted(Channel.SidecarReconstruct, async (_event, request: ReconstructRequest) => {
    const cancelled = supervisor.watchCancel('reconstruct')
    // The renderer never handles filesystem paths; main resolves the session.
    // With a sessionId we reconstruct against its staged frames; otherwise we
    // allocate a fresh (empty) session directory as a fallback.
    let framesDir: string
    let outputDir: string
    let cacheDir: string
    if (request.sessionId) {
      // The session id is a temp-dir path; reject anything outside temp so a
      // hostile renderer cannot point reconstruction at arbitrary directories.
      await assertUnderTmp(request.sessionId)
      ;({ framesDir, outputDir, cacheDir } = sessions.resolve(request.sessionId))
    } else {
      const session = await sessions.createSession()
      ;({ framesDir, outputDir, cacheDir } = session)
    }
    if (cancelled()) throw new Error(tagError('cancelled', 'cancelled'))
    return supervisor.reconstruct({
      framesDir,
      backend: request.backend,
      outputDir,
      cacheDir,
      quality: request.quality,
      color: request.color,
      checkpoint: request.checkpoint,
      device: request.device,
      output: request.output,
      motion: request.motion,
      depthModel: request.depthModel,
      markerless: request.markerless,
      ciclop: request.ciclop,
    })
  })

  handleTrusted(Channel.CiclopCalibrate, async (_event, request: CiclopCalibrateRequest) => {
    const cancelled = supervisor.watchCancel('calibrate')
    await assertUnderTmp(request.sessionId)
    if (cancelled()) throw new Error(tagError('cancelled', 'cancelled'))
    const { framesDir } = sessions.resolve(request.sessionId)
    return supervisor.ciclopCalibrate({
      framesDir,
      method: request.method,
      calibration: request.calibration,
      pattern: request.pattern,
    })
  })

  handleTrusted(Channel.ChooseMedia, async (event, kind: unknown): Promise<ChosenMedia | null> => {
    // The renderer says which it wants: Windows and Linux cannot show one
    // dialog that picks both a file and a folder (they show a folder picker).
    // The kind returned is still read from the chosen path, so it is correct.
    if (!isMediaKind(kind)) throw new Error('chooseMedia expects "video" or "folder"')
    const options: Electron.OpenDialogOptions =
      kind === 'video'
        ? {
            title: 'Choose a video',
            properties: ['openFile'],
            filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'mkv', 'avi', 'webm'] }],
          }
        : {
            title: 'Choose a folder of photos, or a depth recording',
            properties: ['openDirectory'],
          }
    const { canceled, filePaths } = await openDialog(event, options)
    const chosen = canceled ? undefined : filePaths[0]
    if (!chosen) return null
    const path = await realpath(chosen)
    const info = await stat(path)
    // Hand back a token, not the path; main keeps the real path so prepareMedia
    // can only ever read a location the user actually picked in the dialog.
    const token = randomUUID()
    approvedMedia.set(token, path)
    return { token, kind: info.isDirectory() ? 'folder' : 'video' }
  })

  handleTrusted(
    Channel.SidecarPrepareMedia,
    async (_event, request: ImportMediaRequest): Promise<ImportMediaResult> => {
      const cancelled = supervisor.watchCancel('import')
      const source = approvedMedia.get(request.token)
      if (!source) throw new Error('media selection expired; choose the file again')
      // Imported media gets its own session directory, so its staged keyframes
      // reconstruct through the exact same path as a live capture.
      const session = await sessions.createSession()
      if (cancelled()) throw new Error(tagError('cancelled', 'cancelled'))
      const { frameCount } = await supervisor.prepareMedia({
        source,
        framesDir: session.framesDir,
        maxFrames: request.maxFrames,
      })
      return { sessionId: session.sessionId, frameCount }
    },
  )

  handleTrusted(Channel.SidecarLiveReconstruct, async (_event, request: LiveReconstructRequest) => {
    // Live reconstruction always runs against a real capture session's frames.
    const cancelled = supervisor.watchCancel('live')
    await assertUnderTmp(request.sessionId)
    // Stop pressed during the path check: the scan is over before it began.
    if (cancelled()) return
    const { framesDir, outputDir, cacheDir } = sessions.resolve(request.sessionId)
    await supervisor.liveReconstruct({
      framesDir,
      outputDir,
      cacheDir,
      color: request.color,
      motion: request.motion,
      markerless: request.markerless,
    })
  })

  handleTrusted(Channel.DepthSensors, () => supervisor.depthSensors())

  handleTrusted(Channel.DepthStream, async (_event, request: unknown) => {
    const params = depthStreamParams(request)
    // The sensor opens for one process: the relay lets go first.
    await relay.host.stop()
    await supervisor.depthStream(params)
  })

  handleTrusted(Channel.DepthStage, async (_event, raw: unknown) => {
    const request = depthStageRequest(raw)
    await assertUnderTmp(request.sessionId)
    const framesDir = sessions.activeFramesDir(request.sessionId)
    const { sessionId: _sessionId, ...rest } = request
    return supervisor.depthStage({ ...rest, framesDir })
  })

  handleTrusted(Channel.SidecarCancel, (_event, kinds: unknown) => {
    if (!isJobKindList(kinds)) throw new Error('cancel expects a list of job kinds')
    return supervisor.cancel(kinds)
  })

  handleTrusted(Channel.SaveFile, async (event, request: SaveFileRequest) => {
    const { canceled, filePath } = await saveDialog(event, { defaultPath: request.defaultName })
    if (canceled || !filePath) return null
    await writeFile(filePath, request.data)
    savedPaths.add(filePath)
    return filePath
  })

  handleTrusted(Channel.ExportArtifact, async (event, request: ExportArtifactRequest) => {
    // Guard the source path the same way ReadArtifact does: the renderer must
    // not be able to copy arbitrary files off disk to a user-chosen location.
    const source = await assertUnderTmp(request.sourcePath)
    const { canceled, filePath } = await saveDialog(event, { defaultPath: request.defaultName })
    if (canceled || !filePath) return null
    // The COLMAP output is a directory, not a file; copy it recursively. Every
    // other artifact is a single file.
    const info = await stat(source)
    if (info.isDirectory()) {
      await cp(source, filePath, { recursive: true })
    } else if (source.toLowerCase().endsWith('.obj')) {
      await saveObjWithMaterial(source, filePath)
    } else {
      await copyFile(source, filePath)
    }
    savedPaths.add(filePath)
    return filePath
  })

  handleTrusted(Channel.ReadArtifact, async (_event, request: ReadArtifactRequest) => {
    // Only sidecar output under the temp directory is readable, so the renderer
    // cannot use this to read arbitrary files on disk.
    const real = await assertUnderTmp(request.path)
    return readFile(real)
  })

  handleTrusted(Channel.Da3Status, () => da3Pack.status())
  handleTrusted(Channel.Da3Install, async () => {
    // After a real install, respawn the sidecar so it imports the new torch and
    // DA3 stack from the pack folder, once nothing is running. A failure
    // (unsupported platform, no wheel, network) rejects to the renderer, which
    // surfaces the message. A second invoke while installed changes nothing.
    const before = da3Pack.isInstalled()
    await da3Pack.install()
    if (!before && da3Pack.isInstalled()) await supervisor.restartWhenIdle()
  })
  handleTrusted(Channel.Da3Cancel, () => da3Pack.cancel())
  // The sidecar reads MONOCLE_DA3_LARGE_CKPT at start, so it restarts once
  // the weights arrive or go (when idle, as for the pack).
  handleTrusted(Channel.Da3InstallLarge, async () => {
    await da3Pack.installLarge()
    await supervisor.restartWhenIdle()
  })
  handleTrusted(Channel.Da3RemoveLarge, async () => {
    await da3Pack.removeLarge()
    await supervisor.restartWhenIdle()
  })
  handleTrusted(Channel.Da3Remove, async () => {
    const before = da3Pack.isInstalled()
    await da3Pack.remove()
    if (before) await supervisor.restartWhenIdle()
  })

  handleTrusted(Channel.SetUnsavedWork, (_event, unsaved: unknown) => {
    setUnsavedWork(unsaved === true)
  })

  handleTrusted(Channel.Reveal, async (_event, path: string) => {
    // Reveal targets a file this process saved for the user (outside temp, so not
    // temp-restricted). Anything else is ignored, so it cannot be used to probe
    // the filesystem.
    if (!savedPaths.has(path)) return
    shell.showItemInFolder(path)
  })

  supervisor.on('status', (status) => broadcast(Channel.EventSidecarStatus, status))
  supervisor.on('progress', (note) => broadcast(Channel.EventSidecarProgress, note))
  supervisor.on('log', (note) => broadcast(Channel.EventSidecarLog, note))
  supervisor.on('meshUpdate', (note) => broadcast(Channel.EventSidecarMeshUpdate, note))
  supervisor.on('depthPreview', (note) => broadcast(Channel.EventDepthPreview, note))

  da3Pack.on('state', (status) => broadcast(Channel.EventDa3State, status))
  da3Pack.on('progress', (progress) => broadcast(Channel.EventDa3Progress, progress))

  return sessions
}

function broadcast(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(channel, payload)
  }
}

// Dialogs are attached to the window that asked, so it cannot be used (and a
// scan cannot be started) while one is open.
function openDialog(
  event: Electron.IpcMainInvokeEvent,
  options: Electron.OpenDialogOptions,
): Promise<Electron.OpenDialogReturnValue> {
  const window = BrowserWindow.fromWebContents(event.sender)
  return window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options)
}

function saveDialog(
  event: Electron.IpcMainInvokeEvent,
  options: Electron.SaveDialogOptions,
): Promise<Electron.SaveDialogReturnValue> {
  const window = BrowserWindow.fromWebContents(event.sender)
  return window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options)
}
