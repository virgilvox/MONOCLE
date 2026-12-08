import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { APP_SCHEME } from './window'

/**
 * Whether an IPC message came from the app's own renderer. Electron's security
 * checklist (item 17) asks every handler to validate the sender: a subframe or
 * an unexpectedly navigated frame still gets the preload's ipcRenderer. URLs are
 * compared with a parser, never a string prefix (checklist item 13).
 */
export function isTrustedSenderUrl(senderUrl: string | undefined, devServer?: string): boolean {
  if (!senderUrl) return false
  let url: URL
  try {
    url = new URL(senderUrl)
  } catch {
    return false
  }
  if (url.protocol === `${APP_SCHEME}:` && url.host === 'bundle') return true
  if (devServer) {
    try {
      return url.origin === new URL(devServer).origin
    } catch {
      return false
    }
  }
  return false
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const url = event.senderFrame?.url
  if (!isTrustedSenderUrl(url, process.env.ELECTRON_RENDERER_URL)) {
    throw new Error(`rejected IPC from untrusted sender ${url ?? '(unknown)'}`)
  }
}

/** `ipcMain.handle` that refuses messages from anything but the app renderer. */
export function handleTrusted<Args extends unknown[], Result>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: Args) => Result,
): void {
  ipcMain.handle(channel, (event, ...args) => {
    assertTrustedSender(event)
    return handler(event, ...(args as Args))
  })
}
