// Runs in Electron. full.js and minimal.js think they start pinokiod; what they
// get here is a stand-in that connects them to the engine already running.
const Module = require('module')
const net = require('net')
const path = require('path')
const { address, receive, send } = require('./link')

const CONNECT_LIMIT = 30000
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let engine // the only connection of this process
let startIcon

class Engine {
  constructor(config) {
    this.config = config
    this.port = config.port || 42000
    const Store = require('pinokiod/kernel/store')
    const store = new Store()
    const get = (key) => (store.exists() ? store.get(key) : config.store.get(key))
    this.kernel = {
      store: { get },
      homedir: get('home') || process.env.PINOKIO_HOME,
      path: (...args) => path.resolve(this.kernel.homedir, ...args),
      // The window leaves; the engine and the apps stay.
      kill: () => require('electron').app.exit(0),
      shell: { reset: () => {} },
    }
  }

  async running() {
    return false // the engine checks the port itself
  }

  start(options) {
    engine = this
    this.options = options
    return new Promise((resolve, reject) => {
      this.settle = { resolve, reject }
      this.connect()
    })
  }

  async connect() {
    const limit = Date.now() + CONNECT_LIMIT
    let insist = Date.now() + 2000
    while (Date.now() < limit) {
      // The icon that was there may have been closing when we started.
      if (Date.now() > insist) {
        startIcon()
        insist = Date.now() + 2000
      }
      const socket = net.connect(address())
      const connected = await new Promise((resolve) => {
        socket.once('connect', () => resolve(true))
        socket.once('error', () => resolve(false))
      })
      if (connected) {
        this.socket = socket
        socket.on('error', () => {})
        socket.on('close', () => { if (!this.leaving) this.connect() })
        receive(socket, (message) => this.onMessage(message))
        return
      }
      await delay(100)
    }
    this.fail('The Pinokio engine did not answer. See logs/stdout.txt in the Pinokio folder.')
  }

  fail(text) {
    this.leaving = true
    if (this.settle) this.settle.reject(new Error(text))
    this.settle = null
  }

  async onMessage({ type, seq, payload, ...message }) {
    const { app, BrowserWindow } = require('electron')
    const { options } = this
    const answer = (value) => send(this.socket, { type: 'answer', seq, value })
    if (type === 'failed') this.fail(message.text)
    if (type === 'ready') {
      this.port = message.port
      this.kernel.homedir = message.home
      this.refresh(message.look)
      if (message.clearCache) {
        await options.browser.clearCache()
        send(this.socket, { type: 'cacheCleared' })
      }
      if (this.settle) this.settle.resolve()
      else BrowserWindow.getAllWindows().forEach((win) => win.webContents.reload()) // the engine came back
      this.settle = null
    }
    if (type === 'refresh') this.refresh(message.look)
    if (type === 'quit') {
      this.leaving = true
      app.quit()
    }
    if (type === 'restart') {
      this.leaving = true
      options.onrestart()
    }
    if (type === 'clearCache') answer(await options.browser.clearCache().then(() => true, () => false))
    if (type === 'open') answer(await options.browser.open(payload).catch(() => null))
    if (type === 'requestPermissions') {
      answer(options.browser.requestPermissions
        ? await options.browser.requestPermissions(payload).catch(() => null)
        : null)
    }
  }

  refresh({ theme, colors }) {
    Object.assign(this, { theme, colors })
    if (this.options.onrefresh) this.options.onrefresh({ theme, colors })
  }
}

// minimal.js adds its own tray icon and a notice each time.
class NoTray {
  setToolTip() {}
  setContextMenu() {}
  popUpContextMenu() {}
  on() {}
}
class NoNotification {
  show() {}
}

// A window opened by loadFile() is shown just after it has loaded.
const shown = (win) => Promise.race([delay(3000), new Promise((resolve) => {
  if (win.isVisible()) resolve()
  else win.once('show', resolve)
})])

const linkIn = (args) => args.find((arg) => arg.startsWith('pinokio:'))

const install = (options) => {
  startIcon = options.startIcon
  const electron = require('electron')
  const { app, BrowserWindow } = electron
  const { autoUpdater } = require('electron-updater')

  const forMinimal = Object.create(electron, {
    Tray: { value: NoTray },
    Notification: { value: NoNotification },
  })
  const load = Module._load
  Module._load = function (request, parent, ...rest) {
    if (request === 'pinokiod') return Engine
    if (request === 'electron' && parent && path.basename(parent.filename || '') === 'minimal.js') return forMinimal
    return load.call(this, request, parent, ...rest)
  }

  // Closing the window is no longer leaving Pinokio, so it must not install.
  autoUpdater.autoInstallOnAppQuit = false
  // Installing replaces files that the engine and the icon are using.
  electron.autoUpdater.on('before-quit-for-update', () => {
    if (!engine) return
    engine.leaving = true
    send(engine.socket, { type: 'quit' })
  })

  let ready = false
  const waiting = []
  const { on } = app
  app.on = function (event, listener) {
    // full.js waits a second here for the shells, which now live in the engine.
    // With the engine already running, the splash can close before the main
    // window exists, and that is not the user leaving.
    if (event === 'window-all-closed') {
      return on.call(this, event, () => setTimeout(() => {
        if (BrowserWindow.getAllWindows().length === 0) app.quit()
      }, 100))
    }
    // It also opens a window at once, which fails while the engine starts.
    if (event === 'second-instance') {
      return on.call(this, event, (...args) => {
        if (ready) listener(...args)
        else if (linkIn(args[1])) waiting.push(() => listener(...args))
      })
    }
    return on.call(this, event, listener)
  }

  const { start } = Engine.prototype
  Engine.prototype.start = async function (options) {
    await start.call(this, options)
    // Closing the splash while it is still loading crashes Electron.
    await Promise.all(BrowserWindow.getAllWindows().map(shown))
    if (engine.minimal) leaveWhenUpdated(autoUpdater, app)
    setTimeout(() => {
      ready = true
      const link = linkIn(process.argv)
      const win = BrowserWindow.getAllWindows().sort((a, b) => b.id - a.id)[0] // the newest: the splash is older
      if (link && win && !engine.minimal) {
        const url = `http://localhost:${this.port}/pinokio/${link.replace(/pinokio:[\/]+/, '')}`
        win.webContents.once('did-finish-load', () => win.loadURL(url).catch(() => {}))
      }
      waiting.splice(0).forEach((open) => open())
    }, 0)
  }
  Object.defineProperty(Engine.prototype, 'minimal', {
    get() { return ['minimal', 'background'].includes(this.kernel.store.get('mode')) },
  })
}

// In minimal mode Electron only opens the browser and looks for updates.
const leaveWhenUpdated = (autoUpdater, app) => {
  const leave = () => app.exit(0)
  autoUpdater.on('update-not-available', leave)
  autoUpdater.on('error', leave)
}

module.exports = { install, Engine }
