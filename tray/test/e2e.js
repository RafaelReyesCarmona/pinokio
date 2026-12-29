// Drives the real Pinokio through the tray's own menu, with throwaway home
// folders and two fixture apps. Options: --tray-hidden, --minimal.
// Run it with run-e2e.sh: it ends through the tray's own Quit, which kills the
// process, so the verdict is the last line it reports and not the exit code.
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pinokio-tray-'))
process.env.HOME = process.env.USERPROFILE = tmp
process.env.PINOKIO_TRAY = '1'
const home = path.join(tmp, 'pinokio')
process.env.PINOKIO_HOME = home

const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const demo = path.join(home, 'api', 'demo')
write(path.join(demo, 'pinokio.js'), `module.exports = {
  version: '4.0', title: 'Demo & Co',
  menu: async (kernel, info) => [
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

const minimal = process.argv.includes('--minimal')
if (minimal) write(path.join(tmp, '.pinokio', 'config.json'), JSON.stringify({ mode: 'minimal' }))

const { app, BrowserWindow, Tray, dialog, shell } = require('electron')
app.setPath('userData', path.join(tmp, 'userData'))
const hidden = process.argv.includes('--tray-hidden')
const opened = []
shell.openExternal = async (url) => { opened.push(url) }
const trays = new Set()
const { setToolTip } = Tray.prototype
Tray.prototype.setToolTip = function (...args) {
  trays.add(this)
  return setToolTip.apply(this, args)
}
const asked = []
dialog.showMessageBox = async (options) => { asked.push(options); return { response: 0 } }
dialog.showErrorBox = (title, text) => fail(new Error(`${title}: ${text}`))

// pinokiod redirects console.log, so report through the file descriptor.
const logFile = process.env.E2E_LOG
const say = (text) => {
  try { fs.writeSync(2, `${text}\n`) } catch (_) {}
  if (logFile) fs.appendFileSync(logFile, `${text}\n`)
}
const fail = (error) => {
  say(`E2E FAILED ${error.stack}`)
  app.exit(1)
}
setTimeout(() => fail(new Error('timeout')), 280000)

const finish = () => {
  say('E2E PASSED')
  actions.quit()
}

// Slow spots would freeze the menu for the user, so make them visible.
let lastTick = Date.now()
setInterval(() => {
  const late = Date.now() - lastTick - 250
  if (late > 1500) say(`note - main process was blocked for ${late} ms`)
  lastTick = Date.now()
}, 250)
// Pinokio's first start on a cold Windows machine keeps Node's file threads busy
// for about a minute, which delays every app action (also in its own window).
let probing = false
setInterval(async () => {
  if (probing) return
  probing = true
  const began = Date.now()
  await fs.promises.stat(__filename)
  if (Date.now() - began > 1500) say(`note - a file read waited ${Date.now() - began} ms`)
  probing = false
}, 250)
for (const name of ['execSync', 'execFileSync', 'spawnSync']) {
  const childProcess = require('child_process')
  const original = childProcess[name]
  childProcess[name] = (...args) => {
    const began = Date.now()
    try { return original(...args) } finally {
      if (Date.now() - began > 1500) say(`note - ${name} ${String(args[0]).slice(0, 80)} took ${Date.now() - began} ms`)
    }
  }
}

const until = async (what, check, limit = 120000) => {
  const began = Date.now()
  const deadline = began + limit
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  say(`ok - ${what} (${Date.now() - began} ms)`)
}

const Pinokiod = require('pinokiod')
const { start } = Pinokiod.prototype
let ready = false
Pinokiod.prototype.start = async function (...args) {
  const result = await start.apply(this, args)
  setTimeout(() => { ready = true }, 1500)
  return result
}

const { actions, buildContextMenu } = require('..')
require('../../main.js')

const t = require('../strings')
const labels = () => (/^es\b/i.test(app.getLocale()) ? t.es : t.en)
const contextMenu = async () => {
  const began = Date.now()
  const menu = await buildContextMenu()
  if (Date.now() - began > 2500) fail(new Error(`the menu took ${Date.now() - began} ms to open`))
  return menu
}
const root = async (label) => (await contextMenu()).items.find((item) => item.label.includes(label))
const entry = async (name, label) => {
  const item = await root(name)
  return item && item.submenu ? item.submenu.items.find((sub) => sub.label === label) : null
}
const windows = () => BrowserWindow.getAllWindows()

const run = async () => {
  await until('pinokio started', () => ready)
  const l = labels()
  await until('there is exactly one tray icon', () => [...trays].filter((tray) => !tray.isDestroyed()).length === 1)

  if (minimal) {
    assert.strictEqual(trays.size, 2, 'minimal.js still creates a tray icon to replace')
    assert.strictEqual(opened.length, hidden ? 0 : 1, 'the browser opens unless started hidden')
    ;(await root(l.open)).click()
    await until('open uses the browser', () => opened.length === (hidden ? 1 : 2))
    assert.strictEqual(await root(l.background), undefined)
    return finish()
  }

  if (hidden) {
    await until('no window after a hidden start', () => windows().length === 0)
    ;(await root(l.open)).click()
    await until('open shows a window', () => windows().length === 1 && windows()[0].isVisible())
  } else {
    await until('main window is open', () => windows().length === 1)
  }
  windows().forEach((win) => win.close())
  await until('window closed', () => windows().length === 0)
  await new Promise((resolve) => setTimeout(resolve, 2500)) // full.js would quit after 1 s
  say('ok - still running with no windows')

  await until('the menu lists the apps', () => root('Demo && Co'))
  assert.strictEqual((await entry('Demo', l.stop)).enabled, false)
  ;(await entry('Demo', l.start)).click()
  await until('app started', async () => { const e = await entry('Demo', l.stop); return e && e.enabled })
  ;(await entry('Demo', l.stop)).click()
  await until('app stopped', async () => { const e = await entry('Demo', l.start); return e && e.enabled })

  ;(await entry('Demo', l.start)).click()
  await until('app started again', async () => { const e = await entry('Demo', l.stop); return e && e.enabled })
  ;(await entry('Demo', l.update)).click()
  await until('running app is stopped and updated', () => asked.length === 1 && fs.existsSync(path.join(demo, 'updated.txt')))
  await until('update finished', async () => { const e = await entry('Demo', l.start); return e && e.enabled })

  ;(await entry('Fresh', l.start)).click()
  await until('an app that is not installed opens its page', () => windows().some((win) => win.webContents.getURL().includes('/pinokio/browser/fresh')))

  ;(await entry('Demo', l.remove)).click()
  await until('app deleted', () => asked.length === 2 && !fs.existsSync(demo))
  await until('deleted app left the menu', async () => !(await root('Demo')))
  assert(fs.existsSync(path.join(home, 'api', 'fresh')), 'other apps are untouched')

  if (process.platform === 'win32') {
    const login = require('../login')
    const before = login.isEnabled()
    login.setEnabled(true)
    assert.strictEqual(login.isEnabled(), true)
    login.setEnabled(false)
    assert.strictEqual(login.isEnabled(), false)
    if (before) login.setEnabled(true)
    say('ok - start with Windows can be switched on and off')
  }
  finish()
}
run().catch(fail)
