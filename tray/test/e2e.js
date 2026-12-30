// Drives the real engine and the real windows, playing the part of the icon:
// it sends what pinokio-tray.exe sends. Throwaway folders and two fixture apps.
// Usage: node tray/test/e2e.js [--minimal]
// Close your own Pinokio first: it uses the same port.
const assert = require('assert')
const { spawn, execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const root = path.resolve(__dirname, '..', '..')
const electron = require(path.join(root, 'node_modules', 'electron'))
const { MARK } = require('../link')
const minimal = process.argv.includes('--minimal')
const server = 'http://localhost:42000'
const DEBUG_PORT = 9333

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pinokio-tray-'))
const home = path.join(tmp, 'pinokio')
const env = {
  ...process.env,
  HOME: tmp,
  USERPROFILE: tmp,
  PINOKIO_HOME: home,
  PINOKIO_TRAY_DATA: path.join(tmp, 'data'),
  PINOKIO_TRAY_ICON: process.execPath, // ends at once, like a second icon
  PINOKIO_TRAY_LANG: 'en',
}

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const demo = path.join(home, 'api', 'demo')
write(path.join(demo, 'pinokio.js'), `module.exports = {
  version: '4.0', title: 'Demo & Co',
  menu: async () => [
    { default: true, text: 'Start', href: 'start.js' },
    { text: 'Update', href: 'update.js' },
  ],
}`)
write(path.join(demo, 'start.js'), `module.exports = { daemon: true, run: [{ method: 'process.wait' }] }`)
write(path.join(demo, 'update.js'), `module.exports = { run: [{ method: 'fs.write', params: { path: 'updated.txt', text: 'ok' } }] }`)
write(path.join(home, 'api', 'fresh', 'pinokio.js'), `module.exports = {
  version: '4.0', title: 'Fresh', menu: async () => [{ default: true, text: 'Install', href: 'install.js' }],
}`)
write(path.join(home, 'api', 'fresh', 'install.js'), `module.exports = { run: [] }`)
if (minimal) write(path.join(tmp, '.pinokio', 'config.json'), JSON.stringify({ mode: 'minimal' }))

// Windows gives Electron its folders from here, if they exist.
for (const dir of ['Roaming', 'Local']) fs.mkdirSync(path.join(tmp, 'AppData', dir), { recursive: true })
env.APPDATA = path.join(tmp, 'AppData', 'Roaming')
env.LOCALAPPDATA = path.join(tmp, 'AppData', 'Local')

const log = fs.openSync(path.join(tmp, 'log.txt'), 'a')
const say = (text) => console.log(text)
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (what, check, limit = 60000) => {
  const began = Date.now()
  while (!(await check())) {
    if (last('failed')) throw new Error(`the engine failed: ${last('failed').text}`)
    if (Date.now() > began + limit) throw new Error(`timed out: ${what}`)
    await delay(100)
  }
  say(`ok - ${what} (${Date.now() - began} ms)`)
}

// ---- the icon ------------------------------------------------------------------

let engine
let restarted = false
let told = [] // what the engine asked of the icon
const count = (type) => told.filter((message) => message.type === type).length
const last = (type) => told.filter((message) => message.type === type).pop()
const tell = (message) => engine.stdin.write(`${JSON.stringify(message)}\n`)

const startEngine = () => {
  const child = spawn(electron, [path.join(root, 'tray', 'engine.js')], {
    env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', log],
  })
  engine = child
  let rest = ''
  child.stdin.on('error', () => {})
  child.stdout.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop()
    for (const line of lines) {
      if (!line.startsWith(MARK)) {
        fs.writeSync(log, `${line}\n`)
        continue
      }
      const message = JSON.parse(line.slice(MARK.length))
      told.push(message)
      if (message.type === 'confirm') tell({ type: 'answer', seq: message.seq, yes: true })
      if (message.type === 'open') openWindow(message.page)
    }
  })
  child.on('exit', () => {
    child.gone = true
    if (last('restart') && !restarted) {
      restarted = true
      startEngine()
    }
  })
}

let sequence = 0
const menu = async () => {
  const seq = ++sequence
  const began = Date.now()
  tell({ type: 'menu', seq, login: false })
  while (!last('menu') || last('menu').seq !== seq) {
    if (Date.now() - began > 2500) throw new Error('the menu took more than 2.5 s')
    await delay(20)
  }
  return last('menu').items
}
const item = async (label) => (await menu()).find((entry) => entry.label && entry.label.includes(label))
const entry = async (name, label) => {
  const app = await item(name)
  return app && app.submenu && app.submenu.find((sub) => sub.label === label)
}
const click = async (target) => tell({ type: 'click', id: (await target).id })
const enabled = (name, label) => async () => { const e = await entry(name, label); return e && e.enabled }

// ---- windows -------------------------------------------------------------------

const electrons = new Set()
const openWindow = (page) => {
  const flags = (process.env.ELECTRON_FLAGS || '').split(' ').filter(Boolean)
  const args = [...flags, `--remote-debugging-port=${DEBUG_PORT}`, root]
  if (page) args.push(`pinokio://${page}`)
  const child = spawn(electron, args, { env, stdio: ['ignore', log, log] })
  electrons.add(child)
  child.on('exit', () => electrons.delete(child))
}
const windows = async () => {
  try {
    const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json()
    return targets.filter((target) => target.type === 'page')
  } catch (_) {
    return []
  }
}
const showsHome = async () => (await windows()).some((win) => win.url.startsWith(server))
const closeWindows = async () => {
  for (const win of await windows()) await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/close/${win.id}`)
}
const alive = () => fetch(server).then(() => true, () => false)

// ---- the tests -----------------------------------------------------------------

const t = require('../strings').en

const run = async () => {
  if (await alive()) throw new Error('Pinokio is already running: close it first')
  startEngine()
  openWindow() // at the same time, as when the user opens Pinokio
  if (minimal) {
    await until('minimal mode is ready', () => count('ready') === 1)
    tell({ type: 'open' })
    await until('open uses the browser', () => count('url') === 1 && last('url').url.startsWith(server))
    assert.strictEqual(await item(t.background), undefined)
    assert.strictEqual(count('open'), 0)
    return quit()
  }

  await until('the window shows Pinokio', showsHome)
  await until('the menu lists the apps', () => item('Demo && Co'))
  assert.strictEqual((await entry('Demo', t.stop)).enabled, false)
  await click(entry('Demo', t.start))
  await until('app started', enabled('Demo', t.stop))

  await closeWindows()
  await until('closing the window ends Electron', () => electrons.size === 0, 20000)
  await delay(1500)
  assert(await alive())
  assert.strictEqual(await enabled('Demo', t.stop)(), true)
  assert.strictEqual(last('notify').text, t.stillRunning)
  say('ok - the engine and the app keep running with no windows')

  await click(entry('Demo', t.stop))
  await until('app stopped', enabled('Demo', t.start))
  tell({ type: 'open' })
  await until('open shows the window again', showsHome, 30000)

  // What the setup pages do after installing components. The engine must stay,
  // and with it the only icon.
  const { pid } = engine
  const answer = await fetch(`${server}/restart`, { method: 'POST' }).catch(() => ({}))
  if (answer.body) await answer.text().catch(() => {})
  await delay(2000)
  await until('Pinokio works again after its own restart', alive)
  assert.strictEqual(engine.pid, pid)
  assert(!engine.gone)
  await until('the menu works after it', () => item('Demo && Co'))

  await click(entry('Demo', t.start))
  await until('app started again', enabled('Demo', t.stop))
  await click(entry('Demo', t.update))
  await until('running app is stopped and updated', () => count('confirm') === 1 && fs.existsSync(path.join(demo, 'updated.txt')))
  await until('update finished', enabled('Demo', t.start))

  await click(entry('Fresh', t.start))
  await until('an app that is not installed opens its page', async () =>
    (await windows()).some((win) => win.url.includes('/pinokio/browser/fresh')), 30000)

  await click(entry('Demo', t.remove))
  await until('app deleted', () => count('confirm') === 2 && !fs.existsSync(demo))
  await until('deleted app left the menu', async () => !(await item('Demo')))
  assert(fs.existsSync(path.join(home, 'api', 'fresh')), 'other apps are untouched')

  await click(item(t.login))
  await until('the icon is asked to start with Windows', () => count('login') === 1 && last('login').enabled === true)

  engine.kill('SIGKILL')
  await until('the engine is gone', () => engine.gone)
  startEngine()
  await until('the engine is back', () => count('ready') === 2)
  await until('the open window comes back with it', showsHome, 30000)

  // Its own Restart button closes everything and opens it again.
  await fetch(`${server}/onrestart`, { method: 'POST' }).catch(() => {})
  await until('Pinokio restarts completely', () => restarted && count('ready') === 3)
  await until('and shows its window', showsHome, 30000)
  await quit()
}

const quit = async () => {
  await click(item(t.quit))
  await until('quit ends the engine', () => engine.gone, 20000)
  assert.strictEqual(count('quit'), 1)
  await until('quit closes the windows', async () => electrons.size === 0 && (await windows()).length === 0, 20000)
}

const end = (error) => {
  if (error) {
    console.error(fs.readFileSync(path.join(tmp, 'log.txt'), 'utf8').split('\n').slice(-80).join('\n'))
    console.error('E2E FAILED', error)
  } else {
    say('E2E PASSED')
  }
  for (const child of [engine, ...electrons]) {
    if (!child || child.exitCode !== null) continue
    if (process.platform === 'win32') {
      try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch (_) {}
    } else {
      child.kill('SIGKILL')
    }
  }
  process.exit(error ? 1 : 0)
}
setTimeout(() => end(new Error('timeout')), 280000)
run().then(() => end(), end)
