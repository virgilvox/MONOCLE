/**
 * The relay's IPC handlers: start (stopping the sidecar's own depth stream,
 * since a sensor opens for one process), stop, frame tags, and events out to
 * the renderer.
 */

import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { Channel } from '../../shared/ipc'
import { handleTrusted } from '../ipcGuard'
import { assertUnderTmp } from '../paths'
import type { SessionManager } from '../session'
import type { SidecarSupervisor } from '../sidecar'
import type { HelperLaunch, SensorSource } from './helper'
import { frameTags, sensorRelayRequest } from './params'
import type { SensorRelayHost } from './relayHost'

/** The sidecar's stream gives its helper 3 s to exit, then kills it. */
const SIDECAR_RELEASE_MS = 8000

export interface RelayIpcDeps {
  host: SensorRelayHost
  launch(sensor: SensorSource, uri?: string): HelperLaunch
  sessions: SessionManager
  supervisor: SidecarSupervisor
}

export function registerSensorRelayIpc({ host, launch, sessions, supervisor }: RelayIpcDeps): void {
  handleTrusted(Channel.SensorRelayStart, async (event, raw: unknown) => {
    const request = sensorRelayRequest(raw)
    let recordDir: string | undefined
    if (request.sessionId) {
      await assertUnderTmp(request.sessionId)
      recordDir = join(sessions.activeFramesDir(request.sessionId), 'recording')
    }
    // The sidecar's own stream must let go of the sensor first.
    await supervisor.cancel(['depth'])
    await supervisor.settled(['depth'], SIDECAR_RELEASE_MS)
    await host.start(launch(request.sensor, request.uri), event.sender, recordDir)
  })

  handleTrusted(Channel.SensorRelayStop, () => host.stop())

  handleTrusted(Channel.SensorRelayTags, (_event, tags: unknown) => {
    host.setTags(frameTags(tags))
  })

  host.on('event', (relayEvent) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(Channel.EventSensorRelay, relayEvent)
    }
  })
}
