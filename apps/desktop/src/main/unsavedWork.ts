import { app, BrowserWindow, dialog } from 'electron'

/**
 * A scan the user has not saved lives only in temp folders, which are
 * deleted when the app quits (index.ts, will-quit), and in the window's
 * state, which a closed window loses. The renderer reports whether it holds
 * such a scan; quitting, installing an update, or closing the window then
 * asks first.
 */

let unsaved = false
// Set once the user agreed to discard, so the quit that follows is not asked again.
let discardAgreed = false

export function setUnsavedWork(value: boolean): void {
  unsaved = value
  if (!value) discardAgreed = false
}

export function hasUnsavedWork(): boolean {
  return unsaved && !discardAgreed
}

/** Ask whether to discard the unsaved scan. True when the user agrees. */
export function confirmDiscard(window: BrowserWindow | null, action: string): boolean {
  const options: Electron.MessageBoxSyncOptions = {
    type: 'warning',
    buttons: ['Cancel', `${action} and discard`],
    defaultId: 0,
    cancelId: 0,
    message: 'This scan has not been saved.',
    detail: `If you ${action.toLowerCase()} now, its frames and any model you have not saved are deleted.`,
  }
  const choice = window
    ? dialog.showMessageBoxSync(window, options)
    : dialog.showMessageBoxSync(options)
  if (choice === 1) discardAgreed = true
  return choice === 1
}

/** Ask before quitting (also how an update installs) with an unsaved scan. */
export function guardQuit(): void {
  app.on('before-quit', (event) => {
    if (!hasUnsavedWork()) return
    if (!confirmDiscard(BrowserWindow.getAllWindows()[0] ?? null, 'Quit')) event.preventDefault()
  })
}

/** On macOS a closed window leaves the app running with a fresh, empty
 * window to come: ask before closing one that holds an unsaved scan. */
export function guardWindowClose(window: BrowserWindow): void {
  window.on('close', (event) => {
    if (process.platform !== 'darwin' || !hasUnsavedWork()) return
    if (!confirmDiscard(window, 'Close')) event.preventDefault()
  })
}
