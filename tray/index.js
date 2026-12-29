// Windows tray icon for Pinokio. Loaded by one line at the top of main.js.
//
// The upstream files (full.js, minimal.js) are not edited: this module hooks
// the few points it needs from the outside, before they load. See README.md.
const path = require('path')
const { app, BrowserWindow, Menu, Notification, Tray, dialog, nativeImage, shell } = require('electron')
const Pinokiod = require('pinokiod')
const Store = require('electron-store')
const { Apps } = require('./apps')
const { buildMenu } = require('./menu')
const { forLocale } = require('./strings')
const login = require('./login')

const LIST_WAIT = 1000 // longest the menu waits for a fresh app list
const QUIT_DELAY = 1000 // same wait as full.js, for child processes to go away

const settings = new Store({ name: 'tray', defaults: { background: true, backgroundNoticeShown: false } })
const startHidden = process.argv.includes(login.HIDDEN_FLAG)

let pinokiod
let apps
let t
let tray
let menu // kept so that it is not collected while it is open
let menuPending = false
let mainWindow
let minimal = false
let quitting = false
let skipFirstWindow = startHidden
const busy = new Set()

const notify = (body) => {
  try {
    new Notification({ title: 'Pinokio', body, icon: iconPath }).show()
  } catch (error) {
    console.warn('[tray] notification failed', error)
  }
}
// Own copy: the packaged app leaves assets/icon_small.png out of its files.
const iconPath = path.resolve(__dirname, 'icon.png')

const firstLine = (error) => String((error && error.message) || error || '').split('\n')[0].slice(0, 200)

// ---- windows ---------------------------------------------------------------

const hasMainWindow = () => !!mainWindow && !mainWindow.isDestroyed()

// Pinokio already knows how to show itself when it is launched a second time.
const open = () => app.emit('second-instance', {}, [], process.cwd())

const openPage = (page) => {
  if (minimal) {
    shell.openExternal(`${apps.url}/pinokio/${page}`)
  } else if (hasMainWindow()) {
    app.emit('second-instance', {}, [`pinokio://${page}`], process.cwd())
  } else {
    open()
    if (hasMainWindow()) {
      const win = mainWindow
      win.webContents.once('did-finish-load', () => win.loadURL(`${apps.url}/pinokio/${page}`).catch(() => {}))
    }
  }
}

const onWindowCreated = (_event, win) => {
  if (!tray) {
    // Splash window. When started with Windows, show it only for errors.
    if (startHidden) {
      const show = win.show.bind(win)
      win.show = () => {
        if (win.webContents.getURL().includes('state=error')) show()
      }
    }
    return
  }
  if (minimal || hasMainWindow()) return
  mainWindow = win
  if (skipFirstWindow) {
    skipFirstWindow = false
    win.hide()
    setImmediate(() => { if (!win.isDestroyed()) win.destroy() })
  }
}

// ---- actions ---------------------------------------------------------------

const exclusive = async (item, action) => {
  if (busy.has(item.id)) return
  busy.add(item.id)
  try {
    await action()
  } catch (error) {
    console.error('[tray]', item.id, error)
    dialog.showErrorBox(t.actionFailed(item.name), firstLine(error))
  } finally {
    busy.delete(item.id)
  }
}

const confirm = async (options) => {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: 'Pinokio',
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    ...options,
  })
  return response === 0
}

const stopOrThrow = async (id) => {
  if (!(await apps.stop(id))) throw new Error(t.stopTimeout)
}

const actions = {
  open,
  openBrowser: () => shell.openExternal(apps.url),
  openApp: (item) => openPage(apps.pagePath(item.id)),
  start: (item) => exclusive(item, async () => {
    const result = await apps.start(item.id, (error) => notify(`${t.startFailed(item.name)}: ${firstLine(error)}`))
    if (result === 'started') notify(t.starting(item.name))
    else if (result === 'page') openPage(apps.pagePath(item.id))
    else await shell.openExternal(result.url)
  }),
  stop: (item) => exclusive(item, () => stopOrThrow(item.id)),
  stopAll: (items) => Promise.all(items.map(actions.stop)),
  update: (item) => exclusive(item, async () => {
    if (apps.isRunning(item.id)) {
      const accepted = await confirm({
        message: t.updateRunning(item.name),
        detail: t.updateRunningDetail,
        buttons: [t.updateConfirm, t.cancel],
      })
      if (!accepted) return
      await stopOrThrow(item.id)
    }
    notify(t.updating(item.name))
    try {
      await apps.update(item.id)
      notify(t.updated(item.name))
    } catch (error) {
      console.error('[tray] update', item.id, error)
      notify(`${t.updateFailed(item.name)}: ${firstLine(error)}`)
    }
  }),
  remove: (item) => exclusive(item, async () => {
    const accepted = await confirm({
      message: t.removeQuestion(item.name),
      detail: t.removeDetail(apps.dir(item.id)),
      buttons: [t.removeConfirm, t.cancel],
    })
    if (!accepted) return
    await stopOrThrow(item.id)
    await apps.remove(item.id)
    notify(t.removed(item.name))
  }),
  setLogin: (enabled) => login.setEnabled(enabled),
  setBackground: (enabled) => settings.set('background', enabled),
  restart: () => shutdown(() => {
    if (typeof pinokiod.onrestart === 'function') {
      pinokiod.onrestart()
    } else {
      app.relaunch()
      app.exit()
    }
  }),
  quit: () => shutdown(() => app.quit()),
}

const shutdown = (finish) => {
  if (quitting) return
  quitting = true
  try {
    apps.stopShells()
  } catch (error) {
    console.warn('[tray] could not stop the shells', error)
  }
  setTimeout(finish, QUIT_DELAY)
}

// ---- tray ------------------------------------------------------------------

// Reading the apps can take long while Pinokio prepares itself the first time.
// The menu then shows the previous list, or says that it is loading.
let lastList
let listing
const refreshList = () => {
  listing = listing || apps.list()
    .then((list) => { lastList = list })
    .catch((error) => {
      lastList = null
      console.error('[tray] could not list the apps', error)
    })
    .finally(() => { listing = null })
  return listing
}

const buildContextMenu = async () => {
  await Promise.race([refreshList(), new Promise((resolve) => setTimeout(resolve, LIST_WAIT))])
  const list = lastList && lastList.map((item) => ({
    ...item,
    running: apps.isRunning(item.id),
    busy: busy.has(item.id),
  }))
  return Menu.buildFromTemplate(buildMenu({
    apps: list,
    login: login.isEnabled(),
    background: settings.get('background'),
    showBackground: !minimal, // minimal mode always runs in the background
  }, t, actions))
}

const showMenu = async () => {
  if (menuPending) return
  menuPending = true
  try {
    menu = await buildContextMenu()
    tray.popUpContextMenu(menu)
  } finally {
    menuPending = false
  }
}

const createTray = () => {
  apps = new Apps(pinokiod)
  t = forLocale(app.getLocale())
  refreshList()
  minimal = ['minimal', 'background'].includes(pinokiod.kernel.store.get('mode'))
  const icon = nativeImage.createFromPath(iconPath).resize({ width: 32, height: 32 })
  tray = new Tray(icon)
  tray.setToolTip('Pinokio')
  tray.on('click', open)
  tray.on('right-click', showMenu)
  if (minimal) {
    replaceMinimalTray()
    if (startHidden) skipFirstBrowserTab()
  }
  console.log(icon.isEmpty() ? '[tray] no icon' : '[tray] ready')
}

// minimal.js creates its own, simpler tray icon: remove it so there is only one.
const replaceMinimalTray = () => {
  const { setContextMenu } = Tray.prototype
  Tray.prototype.setContextMenu = function (...args) {
    if (this === tray) return setContextMenu.apply(this, args)
    setImmediate(() => { if (!this.isDestroyed()) this.destroy() })
  }
}

// minimal.js opens the browser as soon as it starts.
const skipFirstBrowserTab = () => {
  const { openExternal } = shell
  shell.openExternal = (...args) => {
    shell.openExternal = openExternal
    return Promise.resolve(args[0] === apps.url ? undefined : openExternal.apply(shell, args))
  }
}

// ---- hooks -----------------------------------------------------------------

const install = () => {
  const { start } = Pinokiod.prototype
  Pinokiod.prototype.start = async function (...args) {
    const result = await start.apply(this, args)
    try {
      pinokiod = this
      createTray()
    } catch (error) {
      // Pinokio must keep working even if an upstream change breaks the tray.
      console.error('[tray] disabled', error)
      if (tray) tray.destroy()
      tray = null
    }
    return result
  }

  // full.js quits when the last window closes. Skip that while in background.
  const { on } = app
  app.on = function (event, listener) {
    if (event !== 'window-all-closed') return on.call(this, event, listener)
    return on.call(this, event, (...args) => {
      if (!tray || quitting || !settings.get('background')) return listener(...args)
      if (!startHidden && !settings.get('backgroundNoticeShown')) {
        settings.set('backgroundNoticeShown', true)
        notify(t.stillRunning)
      }
    })
  }

  app.on('browser-window-created', onWindowCreated)
  app.on('before-quit', () => { quitting = true })
}

if (process.platform === 'win32' || process.env.PINOKIO_TRAY === '1') install()

module.exports = { actions, buildContextMenu }
