const fs = require('fs'), os = require('os'), path = require('path')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pinokio-cap-'))
const steps = process.env.CAP_STEPS
process.env.HOME = process.env.USERPROFILE = tmp
process.env.PINOKIO_HOME = path.join(tmp, 'pinokio')
const write = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t) }
const add = (id, title, update) => {
  const dir = path.join(process.env.PINOKIO_HOME, 'api', id)
  write(path.join(dir, 'pinokio.js'), `module.exports = { version: '4.0', title: ${JSON.stringify(title)}, menu: async () => [{ default: true, text: 'Start', href: 'start.js' }] }`)
  write(path.join(dir, 'start.js'), `module.exports = { daemon: true, run: [{ method: 'process.wait' }] }`)
  if (update) write(path.join(dir, 'update.js'), `module.exports = { run: [] }`)
}
add('chat-local', 'Chat local', true)
add('imagenes', 'Generador de imágenes', true)
add('transcriptor', 'Transcriptor de voz', true)
const { app, Tray } = require('electron')
app.commandLine.appendSwitch('lang', 'es')
app.setPath('userData', path.join(tmp, 'userData'))
let icon
const { setToolTip } = Tray.prototype
Tray.prototype.setToolTip = function (...a) { icon = this; return setToolTip.apply(this, a) }
const Pinokiod = require('pinokiod')
const { start } = Pinokiod.prototype
let server
Pinokiod.prototype.start = async function (...a) { const r = await start.apply(this, a); server = this; return r }
const { actions } = require('..')
require('../../main.js')
const done = new Set()
const step = (name, run) => { if (!done.has(name) && fs.existsSync(path.join(steps, name))) { done.add(name); run() } }
let started = false
setInterval(() => {
  if (!server || !icon) return
  if (!started) {
    started = true
    actions.start({ id: 'imagenes', name: 'Generador de imágenes' })
  }
  const running = Object.values(server.kernel.api.running || {}).some(Boolean)
  if (running) fs.writeFileSync(path.join(steps, 'ready'), JSON.stringify(icon.getBounds()))
  step('menu', () => icon.emit('right-click'))
  step('delete', () => actions.remove({ id: 'transcriptor', name: 'Transcriptor de voz' }))
  step('close', () => require('electron').BrowserWindow.getAllWindows().forEach((w) => w.close()))
}, 300)
