import { app, session, type SerialPort, type WebContents } from 'electron'
import { Channel, type SerialPortOption } from '../shared/ipc'
import { handleTrusted, isTrustedSenderUrl } from './ipcGuard'
import { BLUETOOTH_SERIAL_FEATURE, choosePort, portLabel, withDisabledFeature } from './serialPorts'

/**
 * Web Serial for the Ciclop board. Chromium asks the embedder which port a
 * `navigator.serial.requestPort()` call gets; Electron has no chooser of its
 * own, so this answers: the one likely board straight away, otherwise the
 * renderer is shown the candidates and replies with the user's pick.
 *
 * Only the app's own renderer may use serial at all, through the permission
 * and device handlers below.
 */
/** Keep Web Serial to USB ports. Must run before the app is ready. */
export function disableBluetoothSerial(): void {
  const current = app.commandLine.getSwitchValue('disable-features')
  app.commandLine.appendSwitch(
    'disable-features',
    withDisabledFeature(current, BLUETOOTH_SERIAL_FEATURE),
  )
}

export function installSerialSupport(): void {
  const ses = session.defaultSession
  let pending: ((portId: string) => void) | null = null

  ses.on('select-serial-port', (event, portList, webContents, callback) => {
    event.preventDefault()
    // A newer request replaces one still waiting for the user.
    pending?.('')
    pending = null
    if (!isTrusted(webContents)) {
      callback('')
      return
    }
    const choice = choosePort(portList)
    if (choice.kind === 'pick') {
      callback(choice.portId)
      return
    }
    if (choice.kind === 'none') {
      callback('')
      return
    }
    pending = callback
    const options: SerialPortOption[] = choice.ports.map((port: SerialPort) => ({
      portId: port.portId,
      label: portLabel(port),
    }))
    webContents.send(Channel.EventSerialChoose, options)
  })

  // The renderer's answer to EventSerialChoose: a portId, or null to cancel.
  handleTrusted(Channel.SerialChoose, (_event, portId: unknown) => {
    const callback = pending
    pending = null
    callback?.(typeof portId === 'string' ? portId : '')
  })

  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (permission === 'serial') {
      return isTrustedSenderUrl(requestingOrigin, process.env.ELECTRON_RENDERER_URL)
    }
    // Every other check keeps Electron's default, which is to allow: without a
    // handler that is what the app ran with. The camera prompt is decided by
    // the request handler in permissions.ts, not here.
    return true
  })

  ses.setDevicePermissionHandler((details) => {
    if (details.deviceType !== 'serial') return false
    return isTrustedSenderUrl(details.origin, process.env.ELECTRON_RENDERER_URL)
  })
}

function isTrusted(webContents: WebContents): boolean {
  return isTrustedSenderUrl(webContents.getURL(), process.env.ELECTRON_RENDERER_URL)
}
