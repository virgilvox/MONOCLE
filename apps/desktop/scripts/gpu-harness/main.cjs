// A bare Electron app for GPU checks: one hidden window on a blank local page,
// so scripts can run WebGPU code in the same Chromium the app ships without
// building the app first. Driven by Playwright (see ../gpu-parity.mjs).
const { app, BrowserWindow } = require('electron')
const path = require('node:path')

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 320,
    height: 240,
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false },
  })
  win.loadFile(path.join(__dirname, 'blank.html'))
})
