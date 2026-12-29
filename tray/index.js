// Windows tray icon for Pinokio. Loaded by one line at the top of main.js.
//
//   pinokio-tray.exe (Rust)  the icon; always there
//     └ engine.js            Pinokio's server and the apps, without Electron
//   Pinokio.exe (Electron)   only while a window is open
//
// Without pinokio-tray.exe, Pinokio works as the original does. See README.md.
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const { app } = require('electron')

const HIDDEN_FLAG = '--tray-hidden'

const icon = () => process.env.PINOKIO_TRAY_ICON ||
  (process.platform === 'win32' && (app.isPackaged
    ? path.join(process.resourcesPath, 'tray', 'pinokio-tray.exe')
    : path.join(__dirname, 'host', 'bin', 'pinokio-tray.exe')))

// Only the first icon stays: a second one sees it and ends.
const startIcon = (file) => {
  const args = app.isPackaged ? [] : ['--exe', process.execPath, '--app', app.getAppPath()]
  const child = spawn(file, args, { detached: true, stdio: 'ignore' })
  child.on('error', () => {})
  child.unref()
  return !!child.pid
}

const install = () => {
  const file = icon()
  if (!file || !fs.existsSync(file) || !startIcon(file)) return false
  if (process.argv.includes(HIDDEN_FLAG)) {
    process.exit(0) // started with Windows by an earlier version
  }
  require('./window').install({ startIcon: () => startIcon(file) })
  return true
}

if (!install() && process.platform === 'win32') {
  console.warn('[tray] no icon')
  require('../fast').install()
}
