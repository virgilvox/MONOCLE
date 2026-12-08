// electron-builder afterPack hook: flip Electron fuses on the packaged binary
// before it is signed. Fuses are compile-time switches baked into the Electron
// executable; turning off the ones this app never uses closes well-known ways to
// run arbitrary code through a signed app (ELECTRON_RUN_AS_NODE, NODE_OPTIONS,
// --inspect). See https://www.electronjs.org/docs/latest/tutorial/fuses.
//
// The app spawns its Python sidecar with child_process.spawn, never fork, so it
// does not need RunAsNode. ASAR integrity is left off until it is verified on a
// signed build of every platform.
const { join } = require('node:path')
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses')

function executablePath(context) {
  const { appOutDir, electronPlatformName, packager } = context
  const name = packager.appInfo.productFilename
  if (electronPlatformName === 'darwin' || electronPlatformName === 'mas') {
    return join(appOutDir, `${name}.app`)
  }
  if (electronPlatformName === 'win32') return join(appOutDir, `${name}.exe`)
  return join(appOutDir, packager.executableName)
}

exports.default = async function flipAppFuses(context) {
  await flipFuses(executablePath(context), {
    version: FuseVersion.V1,
    // Re-sign ad hoc on Apple Silicon so an unsigned local build still launches;
    // the real signature is applied afterwards by electron-builder.
    resetAdHocDarwinSignature: context.electronPlatformName === 'darwin' && context.arch === 3,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
  })
}
