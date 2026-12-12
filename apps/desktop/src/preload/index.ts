import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { DepthPreviewNote, LogNote, MeshUpdateNote, ProgressNote } from '@monoclejs/protocol'
import {
  Channel,
  type Da3Progress,
  type Da3Status,
  type MonocleApi,
  type SerialPortOption,
  type SidecarStatus,
  type UpdateAvailableInfo,
  type UpdateDownloadedInfo,
  type UpdateDownloadProgress,
  type UpdateErrorInfo,
} from '../shared/ipc'
import { type RelayEvent, SENSOR_PORT_MESSAGE } from '../shared/sensorRelay'

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T): void => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

const api: MonocleApi = {
  getAppInfo: () => ipcRenderer.invoke(Channel.AppInfo),
  requestCameraAccess: () => ipcRenderer.invoke(Channel.CameraAccess),
  sidecar: {
    getStatus: () => ipcRenderer.invoke(Channel.SidecarStatus),
    start: () => ipcRenderer.invoke(Channel.SidecarStart),
    stop: () => ipcRenderer.invoke(Channel.SidecarStop),
    listBackends: () => ipcRenderer.invoke(Channel.SidecarListBackends),
    getDevice: () => ipcRenderer.invoke(Channel.SidecarDevice),
    reconstruct: (params) => ipcRenderer.invoke(Channel.SidecarReconstruct, params),
    prepareMedia: (request) => ipcRenderer.invoke(Channel.SidecarPrepareMedia, request),
    liveReconstruct: (request) => ipcRenderer.invoke(Channel.SidecarLiveReconstruct, request),
    cancel: (kinds) => ipcRenderer.invoke(Channel.SidecarCancel, kinds),
    onStatus: (listener) => subscribe<SidecarStatus>(Channel.EventSidecarStatus, listener),
    onProgress: (listener) => subscribe<ProgressNote>(Channel.EventSidecarProgress, listener),
    onLog: (listener) => subscribe<LogNote>(Channel.EventSidecarLog, listener),
    onMeshUpdate: (listener) => subscribe<MeshUpdateNote>(Channel.EventSidecarMeshUpdate, listener),
  },
  session: {
    begin: () => ipcRenderer.invoke(Channel.SessionBegin),
    stageFrame: (request) => ipcRenderer.invoke(Channel.SessionStageFrame, request),
    end: (sessionId) => ipcRenderer.invoke(Channel.SessionEnd, sessionId),
    discard: (sessionId) => ipcRenderer.invoke(Channel.SessionDiscard, sessionId),
  },
  chooseMedia: (kind) => ipcRenderer.invoke(Channel.ChooseMedia, kind),
  saveFile: (request) => ipcRenderer.invoke(Channel.SaveFile, request),
  exportArtifact: (request) => ipcRenderer.invoke(Channel.ExportArtifact, request),
  readArtifact: (request) => ipcRenderer.invoke(Channel.ReadArtifact, request),
  reveal: (path) => ipcRenderer.invoke(Channel.Reveal, path),
  setUnsavedWork: (unsaved) => ipcRenderer.invoke(Channel.SetUnsavedWork, unsaved),
  da3: {
    getStatus: () => ipcRenderer.invoke(Channel.Da3Status),
    install: () => ipcRenderer.invoke(Channel.Da3Install),
    cancel: () => ipcRenderer.invoke(Channel.Da3Cancel),
    remove: () => ipcRenderer.invoke(Channel.Da3Remove),
    installLarge: () => ipcRenderer.invoke(Channel.Da3InstallLarge),
    removeLarge: () => ipcRenderer.invoke(Channel.Da3RemoveLarge),
    onState: (listener) => subscribe<Da3Status>(Channel.EventDa3State, listener),
    onProgress: (listener) => subscribe<Da3Progress>(Channel.EventDa3Progress, listener),
  },
  ciclop: {
    calibrate: (request) => ipcRenderer.invoke(Channel.CiclopCalibrate, request),
  },
  depth: {
    sensors: () => ipcRenderer.invoke(Channel.DepthSensors),
    stream: (request) => ipcRenderer.invoke(Channel.DepthStream, request),
    onPreview: (listener) => subscribe<DepthPreviewNote>(Channel.EventDepthPreview, listener),
    stage: (request) => ipcRenderer.invoke(Channel.DepthStage, request),
  },
  sensorRelay: {
    start: (request) => ipcRenderer.invoke(Channel.SensorRelayStart, request),
    stop: () => ipcRenderer.invoke(Channel.SensorRelayStop),
    setTags: (tags) => ipcRenderer.invoke(Channel.SensorRelayTags, tags),
    record: (sessionId) => ipcRenderer.invoke(Channel.SensorRelayRecord, sessionId),
    endRecording: () => ipcRenderer.invoke(Channel.SensorRelayEndRecording),
    readRecording: (request) => ipcRenderer.invoke(Channel.SensorRelayReadRecording, request),
    onEvent: (listener) => subscribe<RelayEvent>(Channel.EventSensorRelay, listener),
  },
  serial: {
    choose: (portId) => ipcRenderer.invoke(Channel.SerialChoose, portId),
    onChoose: (listener) => subscribe<SerialPortOption[]>(Channel.EventSerialChoose, listener),
  },
  updater: {
    checkForUpdates: () => ipcRenderer.invoke(Channel.UpdateCheck),
    downloadUpdate: () => ipcRenderer.invoke(Channel.UpdateDownload),
    installUpdate: () => ipcRenderer.invoke(Channel.UpdateInstall),
    onUpdateAvailable: (listener) =>
      subscribe<UpdateAvailableInfo>(Channel.EventUpdateAvailable, listener),
    onDownloadProgress: (listener) =>
      subscribe<UpdateDownloadProgress>(Channel.EventUpdateProgress, listener),
    onUpdateDownloaded: (listener) =>
      subscribe<UpdateDownloadedInfo>(Channel.EventUpdateDownloaded, listener),
    onUpdateError: (listener) => subscribe<UpdateErrorInfo>(Channel.EventUpdateError, listener),
  },
}

contextBridge.exposeInMainWorld('api', api)

// A MessagePort cannot cross the context bridge as an argument, so the frames
// port is re-posted to the page as a window message (Electron's documented
// pattern). The page hands it to its fusion worker.
// The preload's typings have no DOM, so the page's window is described here.
const page = globalThis as unknown as {
  postMessage(message: unknown, targetOrigin: string, transfer: unknown[]): void
  location: { origin: string }
}
ipcRenderer.on(Channel.EventSensorPort, (event) => {
  page.postMessage({ type: SENSOR_PORT_MESSAGE }, page.location.origin, event.ports)
})
