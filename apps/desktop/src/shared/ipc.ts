import type {
  BackendInfo,
  CaptureMotion,
  CiclopCalibration,
  DepthPreviewNote,
  DepthSensorsResult,
  DepthStageResult,
  DepthStreamParams,
  CiclopPattern,
  CiclopScanOptions,
  DepthModel,
  LogNote,
  MeshUpdateNote,
  ProgressNote,
  ReconstructDevice,
  ReconstructOutput,
  ReconstructQuality,
  ReconstructResult,
} from '@monoclejs/protocol'
import type {
  FrameTags,
  RecordingReadRequest,
  RecordingSummary,
  RelayEvent,
  RelayStopResult,
  SensorRelayStartRequest,
} from './sensorRelay'
import type { JobKind } from './jobs'

/** Lifecycle of the inference sidecar as surfaced to the UI. */
export type SidecarStatus = 'stopped' | 'starting' | 'ready' | 'error'

export interface AppInfo {
  version: string
  platform: string
  arch: string
}

export interface SaveFileRequest {
  defaultName: string
  data: Uint8Array
}

/**
 * Renderer-facing reconstruction request. When `sessionId` is set, main
 * reconstructs against that capture session's staged frames. Without it, main
 * falls back to allocating an empty session directory.
 */
export interface ReconstructRequest {
  backend: string
  sessionId?: string
  /** Resolution and decimation preset. Defaults to `balanced` when omitted. */
  quality?: ReconstructQuality
  /** Capture and export per-vertex color. */
  color?: boolean
  /** Model checkpoint / size override (Depth Anything 3: base, large, giant). */
  checkpoint?: string
  /** Heavy-path compute device. Defaults to `auto` in the sidecar when omitted. */
  device?: ReconstructDevice
  /** Desired output product. Defaults to `mesh` when omitted. */
  output?: ReconstructOutput
  /** What moved during an Object scan. Defaults to `camera` in the sidecar. */
  motion?: CaptureMotion
  /** The Object scan's depth model for a moving camera. Defaults to `auto`. */
  depthModel?: DepthModel
  /** Estimate camera poses from depth when a depth recording has none
   * (Settings, Markerless tracking). Off when omitted. */
  markerless?: boolean
  /** Laser scan options, for the `ciclop-laser` backend only. */
  ciclop?: CiclopScanOptions
}

/** Calibrate a Ciclop from what a session staged. */
export interface CiclopCalibrateRequest {
  sessionId: string
  method: 'chessboard' | 'empty-platform'
  calibration?: CiclopCalibration | null
  pattern?: CiclopPattern
}

/**
 * A media source the user chose to reconstruct. The real path stays in the main
 * process; the renderer only ever holds an opaque token that maps back to a
 * dialog-approved path, so a compromised renderer cannot point the sidecar at an
 * arbitrary file.
 */
/** What the user imports: one video file, or a folder (photos or a depth recording). */
export type MediaKind = 'video' | 'folder'

export function isMediaKind(value: unknown): value is MediaKind {
  return value === 'video' || value === 'folder'
}

export interface ChosenMedia {
  token: string
  kind: MediaKind
}

/** Ingest a chosen video/folder (by token) into a fresh session's frames dir. */
export interface ImportMediaRequest {
  /** Token minted by chooseMedia; resolves to the approved path in main. */
  token: string
  /** Keyframe budget; sampled evenly and by sharpness. Defaults per the sidecar. */
  maxFrames?: number
}

/** The session the imported keyframes were staged into, and how many there are. */
export interface ImportMediaResult {
  sessionId: string
  frameCount: number
}

/** Start an experimental live reconstruction against a capture session. */
export interface LiveReconstructRequest {
  sessionId: string
  color?: boolean
  /** What moved; the live preview runs the engine the final scan will. */
  motion?: CaptureMotion
  /** As `ReconstructRequest.markerless`. */
  markerless?: boolean
}

/**
 * What a staged image is: a capture frame, or the empty scene a
 * turn-the-object scan computes its masks from.
 */
/**
 * What a session stages: camera frames, the empty scene of a turned-object
 * scan, a Ciclop's per-step laser stripes (JSON) and calibration images, the
 * camera's intrinsics (one JSON file), a turntable scan's angle record (one
 * JSON file), and a surface fused in the app with the record of how (a
 * depth turntable's stops, or a hand-held scan's poses).
 */
export type StagedKind =
  | 'frame'
  | 'background'
  | 'laser'
  | 'calibration'
  | 'intrinsics'
  | 'turntable'
  | 'fused-mesh'
  | 'depth-turntable'
  | 'depth-handheld'

/** Stage a single encoded keyframe into an active capture session. */
export interface StageFrameRequest {
  sessionId: string
  data: Uint8Array
  /** Defaults to `frame`. */
  kind?: StagedKind
}

/** Depth for color frame `index` of a session; see DepthStageParams. */
export interface DepthStageRequest {
  sessionId: string
  index: number
  /** Wall clock in seconds when the color frame was grabbed. */
  captureTime: number
  colorWidth: number
  colorHeight: number
  still?: boolean
}

/** Save an artifact the sidecar wrote (by path) to a user-chosen location. */
export interface ExportArtifactRequest {
  sourcePath: string
  defaultName: string
}

/** Read a sidecar-written artifact (by path) into the renderer for preview. */
export interface ReadArtifactRequest {
  path: string
}

/**
 * State of the optional Depth Anything 3 pack. The pack (PyTorch + the DA3
 * runtime and weights, ~3 GB) is not bundled in the installer; the app downloads
 * it on demand into user app-data. `supported` is false where torch has no
 * prebuilt wheel (Intel Mac, macOS < 14, ARM Linux), with a plain `reason`.
 */
export interface Da3Status {
  /** The pack is fully present and DA3 reconstruction will run. */
  installed: boolean
  /** A download/install is in progress. */
  installing: boolean
  /** This platform can run DA3 at all (torch wheels exist). */
  supported: boolean
  /** Why the pack is unavailable, when `supported` is false. Empty otherwise. */
  reason: string
  /** Rough download size, so the UI can set expectations before the user commits. */
  sizeEstimateBytes: number
  /** The optional Large weights, downloaded separately once the pack is in. */
  large: Da3LargeStatus
}

/** The optional Depth Anything 3 Large weights: better camera placement, a
 * non-commercial licence, three times the download. */
export interface Da3LargeStatus {
  installed: boolean
  installing: boolean
  sizeBytes: number
  /** The licence to show before the download, e.g. "CC BY-NC 4.0". */
  licence: string
  licenceUrl: string
}

/** Progress for an in-flight DA3 pack install, streamed to the renderer. */
export interface Da3Progress {
  /** Which stage is running. */
  phase: 'packages' | 'weights' | 'finalize'
  /** A short human line, e.g. the package currently downloading. */
  message: string
  /** Completion in [0, 1] when known (the weights download); omitted otherwise. */
  fraction?: number
}

/**
 * A newer release the auto-updater found. A serializable subset of
 * electron-updater's UpdateInfo; the renderer never sees the library's types.
 */
export interface UpdateAvailableInfo {
  /** The version string of the available release, e.g. "0.2.0". */
  version: string
  /** ISO date the release was published, when the feed provides it. */
  releaseDate?: string
  /** Human release name, when the feed provides one. */
  releaseName?: string | null
}

/** Download progress for the pending update, forwarded from electron-updater. */
export interface UpdateDownloadProgress {
  /** Completion percentage in [0, 100]. */
  percent: number
  /** Current download rate in bytes per second. */
  bytesPerSecond: number
  /** Bytes downloaded so far. */
  transferred: number
  /** Total bytes to download. */
  total: number
}

/** The update finished downloading and is staged for install on restart. */
export interface UpdateDownloadedInfo {
  version: string
}

/** An auto-updater failure, reduced to a message the renderer can show. */
export interface UpdateErrorInfo {
  message: string
}

/**
 * The single source of truth for the preload bridge. Main type-checks its
 * handlers against this and the renderer type-checks `window.api` against it,
 * so the two processes cannot drift.
 */
export interface MonocleApi {
  getAppInfo(): Promise<AppInfo>
  /** Drive the native camera permission prompt. Resolves true when granted. */
  requestCameraAccess(): Promise<boolean>

  sidecar: {
    getStatus(): Promise<SidecarStatus>
    start(): Promise<void>
    stop(): Promise<void>
    listBackends(): Promise<BackendInfo[]>
    /** The reconstruction compute device the sidecar reported (cpu/mps/cuda), or null. */
    getDevice(): Promise<string | null>
    reconstruct(request: ReconstructRequest): Promise<ReconstructResult>
    /** Ingest a chosen video/folder into a new session and stage its keyframes. */
    prepareMedia(request: ImportMediaRequest): Promise<ImportMediaResult>
    /** Start an experimental live reconstruction; resolves when it is cancelled. */
    liveReconstruct(request: LiveReconstructRequest): Promise<void>
    /** Stop the running sidecar jobs of these kinds, leaving the others. */
    cancel(kinds: JobKind[]): Promise<void>
    onStatus(listener: (status: SidecarStatus) => void): () => void
    onProgress(listener: (note: ProgressNote) => void): () => void
    onLog(listener: (note: LogNote) => void): () => void
    onMeshUpdate(listener: (note: MeshUpdateNote) => void): () => void
  }

  /** Capture-session lifecycle. Frames are staged to disk in the main process. */
  session: {
    /** Start a session. Resolves its id, used to stage frames and reconstruct. */
    begin(): Promise<string>
    /** Write one encoded keyframe, or an empty-scene image with kind
     * `background`. Resolves the session's new count of that kind. */
    stageFrame(request: StageFrameRequest): Promise<number>
    /** Finish a session. Files are kept for the reconstruct step. */
    end(sessionId: string): Promise<void>
    /** Delete a finished session's files: a newer capture replaced it, or a
     * calibration has read them. Saved copies are elsewhere and stay. */
    discard(sessionId: string): Promise<void>
  }

  /** Open a picker for a video file or an image folder. Resolves null if cancelled. */
  /** Windows and Linux cannot offer files and folders in one dialog, so the
   * user says which first. */
  chooseMedia(kind: MediaKind): Promise<ChosenMedia | null>
  /** Prompt for a save location and write bytes. Resolves the path or null. */
  saveFile(request: SaveFileRequest): Promise<string | null>
  /** Copy a sidecar-written artifact to a user-chosen path. Resolves it or null. */
  exportArtifact(request: ExportArtifactRequest): Promise<string | null>
  /** Read a sidecar-written artifact into memory for in-app 3D preview. */
  readArtifact(request: ReadArtifactRequest): Promise<Uint8Array>
  /** Reveal a file in the OS file manager (Finder/Explorer). */
  reveal(path: string): Promise<void>
  /** Say whether the window holds a scan the user has not saved, so quitting,
   * updating or closing the window asks first. */
  setUnsavedWork(unsaved: boolean): Promise<void>

  /**
   * The optional Depth Anything 3 pack (PyTorch + DA3 runtime and weights),
   * downloaded on demand into user app-data rather than shipped in the installer.
   */
  da3: {
    /** Current pack state: installed, installing, supported, size, reason. */
    getStatus(): Promise<Da3Status>
    /** Start the download and install from scratch (an interrupted install is
     * not resumed). Rejects if unsupported. */
    install(): Promise<void>
    /** Cancel an in-flight install and clean up the partial download. */
    cancel(): Promise<void>
    /** Delete the installed pack to reclaim disk. */
    remove(): Promise<void>
    /** Download the optional Large weights (needs the pack). Rejects on failure. */
    installLarge(): Promise<void>
    /** Delete the Large weights only. */
    removeLarge(): Promise<void>
    onState(listener: (status: Da3Status) => void): () => void
    onProgress(listener: (progress: Da3Progress) => void): () => void
  }

  /** The Ciclop scanner's calibration, run by the sidecar on a staged session. */
  ciclop: {
    calibrate(request: CiclopCalibrateRequest): Promise<CiclopCalibration>
  }

  /** Live depth sensors (Orbbec Astra and other OpenNI2 devices). */
  depth: {
    /** Whether support is built and which sensors are plugged in. */
    sensors(): Promise<DepthSensorsResult>
    /** Stream previews until `sidecar.cancel(['depth'])`; then resolves. */
    stream(request: DepthStreamParams): Promise<void>
    onPreview(listener: (note: DepthPreviewNote) => void): () => void
    /** Write the depth for a staged color frame of a session being captured. */
    stage(request: DepthStageRequest): Promise<DepthStageResult>
  }

  /**
   * The sensor relay: streams a depth sensor at full rate to the page, and
   * records it into a capture session when given one. After `start`, the
   * frames port arrives as a window message of type SENSOR_PORT_MESSAGE.
   * Starting it stops the sidecar's depth stream.
   */
  sensorRelay: {
    start(request: SensorRelayStartRequest): Promise<void>
    /** Resolves once the recording is closed; null when nothing was running. */
    stop(): Promise<RelayStopResult | null>
    /** Tags for the frames recorded from now on, such as the turntable angle. */
    setTags(tags: FrameTags): Promise<void>
    /**
     * Record the stream into a session being captured, from now until
     * `endRecording`. Resolves the take's folder name in the session.
     */
    record(sessionId: string): Promise<string>
    /** Stop recording, the stream going on. The summary, or null when nothing recorded. */
    endRecording(): Promise<RecordingSummary | null>
    /** Files of a session's recording, in the order asked. */
    readRecording(request: RecordingReadRequest): Promise<Uint8Array[]>
    onEvent(listener: (event: RelayEvent) => void): () => void
  }

  /**
   * The Ciclop board's port choice. The board itself is driven from the
   * renderer with Web Serial; main only answers which port a
   * `navigator.serial.requestPort()` call gets. With one likely board it
   * opens that one; otherwise it emits onChoose and waits for choose().
   */
  serial: {
    /** Answer an onChoose with the chosen port, or null to cancel. */
    choose(portId: string | null): Promise<void>
    onChoose(listener: (ports: SerialPortOption[]) => void): () => void
  }

  /**
   * In-app auto-update, backed by electron-updater. No-ops in dev (the main
   * process only wires these handlers in a packaged build). Downloads are never
   * automatic: the renderer asks to download, then to install.
   */
  updater: {
    /** Ask the update feed whether a newer release exists. */
    checkForUpdates(): Promise<void>
    /** Begin downloading the available update. */
    downloadUpdate(): Promise<void>
    /** Quit and install the downloaded update, relaunching the app. */
    installUpdate(): Promise<void>
    onUpdateAvailable(listener: (info: UpdateAvailableInfo) => void): () => void
    onDownloadProgress(listener: (progress: UpdateDownloadProgress) => void): () => void
    onUpdateDownloaded(listener: (info: UpdateDownloadedInfo) => void): () => void
    onUpdateError(listener: (error: UpdateErrorInfo) => void): () => void
  }
}

/** A serial port offered to the user when more than one could be the board. */
export interface SerialPortOption {
  portId: string
  label: string
}

/** IPC channel names. Kept in one place so main and preload agree. */
export const Channel = {
  AppInfo: 'app:getInfo',
  CameraAccess: 'camera:requestAccess',
  SidecarStatus: 'sidecar:getStatus',
  SidecarStart: 'sidecar:start',
  SidecarStop: 'sidecar:stop',
  SidecarListBackends: 'sidecar:listBackends',
  SidecarDevice: 'sidecar:getDevice',
  SidecarReconstruct: 'sidecar:reconstruct',
  SidecarPrepareMedia: 'sidecar:prepareMedia',
  SidecarLiveReconstruct: 'sidecar:liveReconstruct',
  SidecarCancel: 'sidecar:cancel',
  ChooseMedia: 'media:choose',
  SessionBegin: 'session:begin',
  SessionStageFrame: 'session:stageFrame',
  SessionEnd: 'session:end',
  SessionDiscard: 'session:discard',
  SaveFile: 'file:save',
  ExportArtifact: 'file:exportArtifact',
  ReadArtifact: 'file:read',
  Reveal: 'file:reveal',
  SetUnsavedWork: 'app:setUnsavedWork',
  UpdateCheck: 'update:check',
  UpdateDownload: 'update:download',
  UpdateInstall: 'update:install',
  Da3Status: 'da3:getStatus',
  Da3Install: 'da3:install',
  Da3Cancel: 'da3:cancel',
  Da3Remove: 'da3:remove',
  Da3InstallLarge: 'da3:installLarge',
  Da3RemoveLarge: 'da3:removeLarge',
  SerialChoose: 'serial:choose',
  CiclopCalibrate: 'ciclop:calibrate',
  DepthSensors: 'depth:sensors',
  DepthStream: 'depth:stream',
  DepthStage: 'depth:stage',
  SensorRelayStart: 'sensorRelay:start',
  SensorRelayStop: 'sensorRelay:stop',
  SensorRelayTags: 'sensorRelay:tags',
  SensorRelayRecord: 'sensorRelay:record',
  SensorRelayEndRecording: 'sensorRelay:endRecording',
  SensorRelayReadRecording: 'sensorRelay:readRecording',
  // main -> renderer streams
  EventSidecarStatus: 'sidecar:event:status',
  EventSidecarProgress: 'sidecar:event:progress',
  EventSidecarLog: 'sidecar:event:log',
  EventSidecarMeshUpdate: 'sidecar:event:meshUpdate',
  EventDepthPreview: 'depth:event:preview',
  EventSensorRelay: 'sensorRelay:event',
  /** Carries the frames MessagePort; the preload re-posts it to the page. */
  EventSensorPort: 'sensorRelay:event:port',
  EventUpdateAvailable: 'update:event:available',
  EventUpdateProgress: 'update:event:progress',
  EventUpdateDownloaded: 'update:event:downloaded',
  EventUpdateError: 'update:event:error',
  EventDa3State: 'da3:event:state',
  EventDa3Progress: 'da3:event:progress',
  EventSerialChoose: 'serial:event:choose',
} as const
