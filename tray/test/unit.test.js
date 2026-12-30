// Run: node --test tray/test/unit.test.js tray/test/contract.test.js
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { Apps } = require('../apps')
const { buildMenu } = require('../menu')
const strings = require('../strings')

const root = path.resolve('/pinokio/api')
const fake = ({ running = {}, fetch } = {}) => {
  const api = {
    running,
    listen() {},
    stop: async ({ params }) => { delete running[params.id] },
  }
  const pinokiod = { port: 42000, kernel: { api, path: (...args) => path.resolve('/pinokio', ...args) } }
  return new Apps(pinokiod, { fetch, retryDelay: 1 })
}
const reply = (status, body) => ({ status, json: async () => body })

test('ids that would reach outside one app folder are refused', async () => {
  const apps = fake({ fetch: () => assert.fail('must not send the request') })
  for (const id of ['', undefined, '.', '..', '../api', 'a/b', 'a/..', '/etc']) {
    await assert.rejects(() => apps.remove(id), /Invalid app/)
  }
  assert.strictEqual(apps.dir('demo.git'), path.join(root, 'demo.git'))
})

test('stop only touches the scripts of that app', async () => {
  const running = {
    [path.join(root, 'demo', 'start.js')]: true,
    [`${path.join(root, 'demo', 'other.js')}?cwd=/x`]: true,
    [path.join(root, 'demo2', 'start.js')]: true,
  }
  const apps = fake({ running })
  assert.strictEqual(await apps.stop('demo'), true)
  assert.deepStrictEqual(Object.keys(running), [path.join(root, 'demo2', 'start.js')])
})

test('delete retries while Windows holds the files, then explains who does', async () => {
  const locked = reply(423, { success: false, error: { causeCode: 'EBUSY', target: 'X', blockers: [{ pid: 7 }] } })
  const answers = [locked, reply(200, { success: true })]
  await fake({ fetch: async () => answers.shift() }).remove('demo')
  assert.strictEqual(answers.length, 0)
  let calls = 0
  await assert.rejects(() => fake({ fetch: async () => { calls++; return locked } }).remove('demo'), /EBUSY\nX\n7/)
  assert.strictEqual(calls, 4)
})

test('menu entries follow the state of each app', () => {
  const state = {
    apps: [
      { id: 'a', name: 'A & B', running: true, canUpdate: false },
      { id: 'c', name: 'C', running: false, canUpdate: true, busy: true },
    ],
    login: true, background: false, showBackground: true,
  }
  const items = buildMenu(state, strings.es, {})
  const a = items.find((item) => item.label === '● A && B').submenu
  const enabled = (label) => a.find((item) => item.label === label).enabled
  assert.strictEqual(enabled('Iniciar'), false)
  assert.strictEqual(enabled('Parar'), true)
  assert.strictEqual(enabled('Actualizar (no disponible)'), false)
  assert.strictEqual(items.find((item) => item.label && item.label.startsWith('C ')).enabled, false)
  assert.strictEqual(items.find((item) => item.label === strings.es.login).checked, true)
  assert.strictEqual(items.find((item) => item.label === strings.es.background).checked, false)
})

test('the menu says whether the app list is loading, unreadable or empty', () => {
  const texts = (apps) => buildMenu({ apps }, strings.es, {}).map((item) => item.label)
  assert(texts(undefined).includes(strings.es.loading))
  assert(texts(null).includes(strings.es.appsFailed))
  assert(texts([]).includes(strings.es.noApps))
})

test('both languages have the same texts', () => {
  assert.deepStrictEqual(Object.keys(strings.es), Object.keys(strings.en))
})

test('app messages still arrive after Pinokio restarts itself', () => {
  const listeners = []
  const newApi = () => ({ running: {}, listen: (_name, listener) => listeners.push(listener) })
  const apps = fake()
  apps.pinokiod.kernel.api = newApi()
  const errors = []
  apps.watchStart(path.join(root, 'a'), (error) => errors.push(error))
  apps.watchStart(path.join(root, 'b'), (error) => errors.push(error))
  assert.strictEqual(listeners.length, 1)
  apps.pinokiod.kernel.api = newApi()
  apps.watchStart(path.join(root, 'c'), (error) => errors.push(error))
  assert.strictEqual(listeners.length, 2)
  listeners[1]({ id: path.join(root, 'c', 'start.js'), type: 'error', data: 'x' })
  assert.deepStrictEqual(errors, ['x'])
})

test('messages survive being cut anywhere, and other text is skipped', () => {
  const { receive } = require('../link')
  const stream = new (require('events'))()
  stream.setEncoding = () => {}
  const got = []
  receive(stream, (message) => got.push(message))
  for (const char of 'noise\n{"type":"a"}\n\n{"type":"ñ"}\n{"type"') stream.emit('data', char)
  assert.deepStrictEqual(got, [{ type: 'a' }, { type: 'ñ' }])
})

test('settings written by the engine are read back, and survive a broken file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pinokio-unit-'))
  process.env.PINOKIO_TRAY_DATA = dir
  const { JsonStore } = require('../link')
  const store = new JsonStore({ name: 'tray', defaults: { background: true } })
  assert.strictEqual(store.get('background'), true)
  store.set('background', false)
  assert.strictEqual(new JsonStore({ name: 'tray', defaults: { background: true } }).get('background'), false)
  fs.writeFileSync(path.join(dir, 'tray.json'), '{')
  assert.strictEqual(store.get('background'), true)
  delete process.env.PINOKIO_TRAY_DATA
})
