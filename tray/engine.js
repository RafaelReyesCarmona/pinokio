// The engine: Pinokio's server without Electron's windows. The Rust icon starts
// it with Pinokio.exe acting as plain Node, and stops it. Windows come and go;
// apps keep running here.
delete process.env.ELECTRON_RUN_AS_NODE // the apps started from here must not get it

const fs = require('fs')
const Module = require('module')
const net = require('net')
const { MARK, address, receive, send, JsonStore } = require('./link')

const LIST_WAIT = 1000 // longest the menu waits for a fresh app list
const QUIT_DELAY = 1000 // same wait as full.js, for child processes to go away

// Electron keeps going after an unexpected error; plain Node would stop, and
// every app with it.
process.on('uncaughtException', (error) => console.error('[engine]', error))
process.on('unhandledRejection', (error) => console.error('[engine]', error))

// config.js reads its settings with electron-store.
const load = Module._load
Module._load = function (request, ...rest) {
  return request === 'electron-store' ? JsonStore : load.call(this, request, ...rest)
}

// pinokiod sends process.stdout to its log file, so write to the pipe itself.
const tell = (message) => {
  try {
    fs.writeSync(1, `\n${MARK}${JSON.stringify(message)}\n`)
  } catch (_) {
    // the icon is gone: stdin ends too, and that closes the engine
  }
}

const strings = require('./strings')
const { buildMenu } = require('./menu')
const t = strings.forLocale(process.env.PINOKIO_TRAY_LANG || Intl.DateTimeFormat().resolvedOptions().locale)
const settings = new JsonStore({ name: 'tray', defaults: { background: true, backgroundNoticeShown: false } })

let pinokiod
let apps
let state = { type: 'starting' }
let ending = false
const busy = new Set()
const windows = new Set()

const firstLine = (error) => String((error && error.message) || error || '').split('\n')[0].slice(0, 200)
const notify = (text) => tell({ type: 'notify', text })
const isMinimal = () => ['minimal', 'background'].includes(pinokiod.kernel.store.get('mode'))

// ---- leaving -------------------------------------------------------------------

const finish = (message, toWindows) => {
  if (ending) return
  ending = true
  for (const socket of windows) send(socket, { type: toWindows })
  server.close()
  try {
    if (apps) apps.stopShells()
  } catch (error) {
    console.warn('[engine] could not stop the shells', error)
  }
  setTimeout(() => {
    if (message) tell(message)
    process.exit(0)
  }, QUIT_DELAY)
}
const quit = () => finish({ type: 'quit' }, 'quit')
// A window restarts itself; without one, `open` says whether to show it after.
const restart = (open) => finish({ type: 'restart', open: open && windows.size === 0 }, 'restart')

// ---- windows -------------------------------------------------------------------

let sequence = 0
const questions = new Map()
const askWindow = (type, payload) => new Promise((resolve) => {
  const [socket] = windows
  if (!socket) return resolve(undefined)
  const seq = ++sequence
  questions.set(seq, { socket, resolve })
  send(socket, { type, seq, payload })
})

const onWindowClosed = (socket) => {
  if (!windows.delete(socket)) return
  for (const [seq, question] of questions) {
    if (question.socket !== socket) continue
    questions.delete(seq)
    question.resolve(undefined)
  }
  if (ending || windows.size > 0 || isMinimal()) return
  if (!settings.get('background')) return quit()
  if (!settings.get('backgroundNoticeShown')) {
    settings.set('backgroundNoticeShown', true)
    notify(t.stillRunning)
  }
}

const server = net.createServer((socket) => {
  socket.on('error', () => {})
  socket.on('close', () => onWindowClosed(socket))
  windows.add(socket)
  send(socket, state)
  receive(socket, (message) => {
    if (message.type === 'answer') {
      const question = questions.get(message.seq)
      questions.delete(message.seq)
      if (question) question.resolve(message.value)
    }
    if (message.type === 'cacheCleared') settings.set('clearCache', false)
    if (message.type === 'quit') quit()
  })
})

const setState = (next) => {
  state = next
  for (const socket of windows) send(socket, state)
}

const look = () => ({ theme: pinokiod.theme, colors: pinokiod.colors })

// What Pinokio asks of Electron, answered by the window when there is one.
const browser = {
  clearCache: async () => {
    if (windows.size > 0) await askWindow('clearCache')
    else settings.set('clearCache', true) // done when a window opens
  },
  open: async (payload = {}) => {
    const answer = await askWindow('open', payload)
    if (answer) return answer
    const url = typeof payload.url === 'string' ? payload.url.trim() : ''
    if (!url) return { ok: false, error: 'missing-url', surface_used: 'browser' }
    openUrl(url)
    return { ok: true, surface_used: 'browser' }
  },
  requestPermissions: async (payload) =>
    (await askWindow('requestPermissions', payload)) || { ok: false, error: 'no-window' },
}

// ---- actions -------------------------------------------------------------------

const openUrl = (url) => {
  if (/^https?:/i.test(url)) tell({ type: 'url', url })
}
const open = () => (isMinimal() ? openUrl(apps.url) : tell({ type: 'open' }))
const openPage = (page) => (isMinimal() ? openUrl(`${apps.url}/pinokio/${page}`) : tell({ type: 'open', page }))

const exclusive = async (item, action) => {
  if (busy.has(item.id)) return
  busy.add(item.id)
  try {
    await action()
  } catch (error) {
    console.error('[tray]', item.id, error)
    tell({ type: 'error', title: t.actionFailed(item.name), text: firstLine(error) })
  } finally {
    busy.delete(item.id)
  }
}

const confirm = ({ message, detail, yes }) => new Promise((resolve) => {
  const seq = ++sequence
  questions.set(seq, { resolve })
  tell({ type: 'confirm', seq, title: message, text: detail, yes, no: t.cancel })
})

const stopOrThrow = async (id) => {
  if (!(await apps.stop(id))) throw new Error(t.stopTimeout)
}

const actions = {
  open,
  openBrowser: () => openUrl(apps.url),
  openApp: (item) => openPage(apps.pagePath(item.id)),
  start: (item) => exclusive(item, async () => {
    const result = await apps.start(item.id, (error) => notify(`${t.startFailed(item.name)}: ${firstLine(error)}`))
    if (result === 'started') notify(t.starting(item.name))
    else if (result === 'page') openPage(apps.pagePath(item.id))
    else openUrl(result.url)
  }),
  stop: (item) => exclusive(item, () => stopOrThrow(item.id)),
  stopAll: (items) => Promise.all(items.map(actions.stop)),
  update: (item) => exclusive(item, async () => {
    if (apps.isRunning(item.id)) {
      const accepted = await confirm({
        message: t.updateRunning(item.name),
        detail: t.updateRunningDetail,
        yes: t.updateConfirm,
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
      yes: t.removeConfirm,
    })
    if (!accepted) return
    await stopOrThrow(item.id)
    await apps.remove(item.id)
    notify(t.removed(item.name))
  }),
  setLogin: (enabled) => tell({ type: 'login', enabled }),
  setBackground: (enabled) => settings.set('background', enabled),
  restart: () => restart(false),
  quit,
}

// ---- menu ----------------------------------------------------------------------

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

// The icon only knows labels and numbers; what each number does stays here.
let clicks = new Map()
const showMenu = async ({ seq, login }) => {
  await Promise.race([refreshList(), new Promise((resolve) => setTimeout(resolve, LIST_WAIT))])
  const template = buildMenu({
    apps: lastList && lastList.map((item) => ({
      ...item,
      running: apps.isRunning(item.id),
      busy: busy.has(item.id),
    })),
    login,
    background: settings.get('background'),
    showBackground: !isMinimal(), // minimal mode always runs in the background
  }, t, actions)
  const next = new Map()
  const number = (items) => items.map(({ click, submenu, ...item }) => {
    if (submenu) return { ...item, submenu: number(submenu) }
    if (!click) return item
    next.set(next.size + 1, click)
    return { ...item, id: next.size }
  })
  const items = number(template)
  clicks = next
  tell({ type: 'menu', seq, items })
}

const onIcon = (message) => {
  if (message.type === 'answer') {
    const question = questions.get(message.seq)
    questions.delete(message.seq)
    if (question) question.resolve(message.yes)
  }
  if (message.type === 'quit') quit()
  if (!apps) return
  if (message.type === 'menu') showMenu(message).catch((error) => console.error('[tray] menu', error))
  if (message.type === 'open') open()
  if (message.type === 'click') {
    const click = clicks.get(message.id)
    if (click) Promise.resolve(click()).catch((error) => console.error('[tray] click', error))
  }
}

// ---- start ---------------------------------------------------------------------

const listen = () => new Promise((resolve, reject) => {
  if (process.platform !== 'win32') fs.rmSync(address(), { force: true })
  server.once('error', reject)
  server.listen(address(), resolve)
})

const start = async () => {
  receive(process.stdin, onIcon)
  process.stdin.on('end', () => finish(null, 'quit')) // the icon is gone
  await listen()
  require('../fast').install()
  const Pinokiod = require('pinokiod')
  pinokiod = new Pinokiod(require('../config'))
  if (await pinokiod.running(pinokiod.port)) throw new Error(t.portInUse(pinokiod.port || 42000))
  await pinokiod.start({
    onquit: quit,
    onrestart: () => restart(true),
    onrefresh: (payload) => {
      if (state.type !== 'ready') return
      state = { ...state, look: payload }
      for (const socket of windows) send(socket, { type: 'refresh', look: payload })
    },
    browser,
  })
  const { Apps } = require('./apps')
  apps = new Apps(pinokiod)
  refreshList()
  setState({
    type: 'ready',
    port: pinokiod.port,
    home: pinokiod.kernel.homedir,
    look: look(),
    clearCache: !!settings.get('clearCache'),
  })
  tell({ type: 'ready' })
}

start().catch((error) => {
  console.error('[engine] could not start', error)
  const text = firstLine(error)
  setState({ type: 'failed', text })
  tell({ type: 'failed', text })
  setTimeout(() => process.exit(1), 1000)
})
