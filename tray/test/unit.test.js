// Run: node --test tray/test/unit.test.js tray/test/contract.test.js
const test = require('node:test')
const assert = require('node:assert')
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
