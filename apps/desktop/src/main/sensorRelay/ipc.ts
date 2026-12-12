/**
 * The relay's IPC handlers: start (stopping the sidecar's own depth stream,
 * since a sensor opens for one process), stop, frame tags, recording into a
 * session while streaming and reading a recording back, and events out to
 * the renderer.
 */

import { basename } from 'node:path'
import { BrowserWindow, type WebContents } from 'electron'
import { Channel } from '../../shared/ipc'
import type { SimulatedScene } from '../../shared/sensorRelay'
import { handleTrusted } from '../ipcGuard'
import { assertUnderTmp } from '../paths'
import type { SessionManager } from '../session'
import type { SidecarSupervisor } from '../sidecar'
import type { HelperLaunch, SensorSource } from './helper'
import { frameTags, sensorRelayRequest } from './params'
import { nextRecordingDir } from './recordingDir'
import { readRecordingFiles, recordingReadRequest } from './recordingRead'
import type { SensorRelayHost } from './relayHost'

/** A sidecar sensor listing gives its helper 10 s (`LIST_TIMEOUT_S`). */
const SIDECAR_RELEASE_MS = 12_000

export interface RelayIpcDeps {
  host: SensorRelayHost
  launch(sensor: SensorSource, uri?: string, scene?: SimulatedScene): HelperLaunch
  sessions: SessionManager
  supervisor: SidecarSupervisor
}

export function registerSensorRelayIpc({ host, launch, sessions, supervisor }: RelayIpcDeps): void {
  let unwatch: () => void = () => {}

  handleTrusted(Channel.SensorRelayStart, async (event, raw: unknown) => {
    const request = sensorRelayRequest(raw)
    let recordDir: string | undefined
    if (request.sessionId) {
      await assertUnderTmp(request.sessionId)
      recordDir = await nextRecordingDir(sessions.activeFramesDir(request.sessionId))
    }
    // A sensor listing the sidecar is running opens the device briefly; let
    // it finish (with its answer) first. This runs in the host's queue, so a
    // Stop pressed meanwhile cancels the start.
    const freeSensor = async () => {
      if (!(await supervisor.settled(['depth'], SIDECAR_RELEASE_MS))) {
        throw new Error('The depth sensor is still busy being listed. Try again.')
      }
    }
    const sender = event.sender
    const started = await host.start(
      launch(request.sensor, request.uri, request.scene),
      sender,
      recordDir,
      freeSensor,
    )
    if (started) {
      unwatch()
      unwatch = stopWhenGone(sender, () => void host.stop())
    }
  })

  handleTrusted(Channel.SensorRelayStop, () => {
    unwatch()
    unwatch = () => {}
    return host.stop()
  })

  handleTrusted(Channel.SensorRelayTags, (_event, tags: unknown) => {
    host.setTags(frameTags(tags))
  })

  handleTrusted(Channel.SensorRelayRecord, async (_event, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new Error('recording needs a session id')
    }
    await assertUnderTmp(sessionId)
    const dir = await nextRecordingDir(sessions.activeFramesDir(sessionId))
    await host.record(dir)
    return basename(dir)
  })

  handleTrusted(Channel.SensorRelayEndRecording, () => host.endRecording())

  handleTrusted(Channel.SensorRelayReadRecording, async (_event, raw: unknown) => {
    const request = recordingReadRequest(raw)
    await assertUnderTmp(request.sessionId)
    return readRecordingFiles(sessions.resolve(request.sessionId).framesDir, request)
  })

  host.on('event', (relayEvent) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(Channel.EventSensorRelay, relayEvent)
    }
  })
}

/**
 * Stop the stream when the page that started it reloads, navigates away,
 * crashes or closes: nothing else would (on macOS the app outlives its last
 * window), and the sensor, the power-save block and any recording would run
 * on with no one reading the frames. In-page navigation is not a reason.
 * Returns a function that stops watching.
 */
export function stopWhenGone(
  page: Pick<WebContents, 'once' | 'removeListener'>,
  stop: () => void,
): () => void {
  const events = ['did-navigate', 'render-process-gone', 'destroyed'] as const
  const onGone = () => {
    dispose()
    stop()
  }
  const dispose = () => {
    for (const name of events) page.removeListener(name as 'destroyed', onGone)
  }
  for (const name of events) page.once(name as 'destroyed', onGone)
  return dispose
}
