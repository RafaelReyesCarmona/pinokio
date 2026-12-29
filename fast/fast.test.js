// Run: node --test fast/fast.test.js
// Also says, after merging a new upstream version, whether the shortcuts still
// find what they replace and give the same answers as the original.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const { createRequire } = require('module')
const os = require('os')
const path = require('path')

const root = path.dirname(require.resolve('pinokiod/package.json'))
const load = createRequire(path.join(root, 'package.json'))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pinokio-fast-'))
const file = path.join(tmp, 'cache.json')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Stand-ins for the slow questions, under the real pinokiod.
const si = load('systeminformation')
const Sysinfo = load('./kernel/sysinfo')
const asked = { graphics: 0, network: 0, init: 0 }
let card = 'old card'
si.graphics = async () => { asked.graphics++; return { controllers: [{ model: card }] } }
si.networkInterfaces = async (which) => { asked.network++; return which ? { which } : [{ iface: 'eth0' }] }
Sysinfo.prototype.init = async function () {
  asked.init++
  this.info = { graphics: await si.graphics(), mem: { total: os.totalmem(), free: 1 } }
}
const originalInit = Sysinfo.prototype.init
const originalSi = { ...si }

// As when Pinokio is closed and opened: only the file stays.
const freshStart = (refreshDelay = 100000) => {
  Sysinfo.prototype.init = originalInit
  Object.assign(si, originalSi)
  Object.assign(asked, { graphics: 0, network: 0, init: 0 })
  require('.').install({ file, refreshDelay })
}
const start = async () => {
  const kernel = { update_sysinfo: async () => { kernel.updated = true } }
  kernel.sys = new Sysinfo()
  await kernel.sys.init(kernel)
  return kernel
}

test('the hardware is asked for once, then remembered', async () => {
  freshStart()
  const [one] = await Promise.all([start(), si.graphics()])
  assert.strictEqual(one.sys.info.graphics.controllers[0].model, 'old card')
  assert.strictEqual(asked.graphics, 1)

  freshStart()
  const { sys } = await start()
  assert.deepStrictEqual(asked, { graphics: 0, network: 0, init: 0 })
  assert.strictEqual(sys.info.graphics.controllers[0].model, 'old card')
  assert(sys.info.mem.free > 1, 'free memory is always the current one')
})

test('a change that nobody noticed is picked up soon after starting', async () => {
  card = 'new card'
  freshStart(20)
  const kernel = await start()
  assert.strictEqual(kernel.sys.info.graphics.controllers[0].model, 'old card')
  await delay(500)
  assert.strictEqual(kernel.sys.info.graphics.controllers[0].model, 'new card')
  assert(kernel.updated)
  freshStart()
  assert.strictEqual((await start()).sys.info.graphics.controllers[0].model, 'new card')
})

test('another computer, driver or Pinokio version starts from zero', async () => {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  data.hardware.key = 'other'
  fs.writeFileSync(file, JSON.stringify(data))
  freshStart()
  await start()
  assert.strictEqual(asked.init, 1)
  fs.writeFileSync(file, 'broken')
  freshStart()
  await start()
  assert.strictEqual(asked.init, 1)
})

test('the network is remembered while the addresses are the same', async () => {
  freshStart()
  assert.deepStrictEqual(await si.networkInterfaces(), [{ iface: 'eth0' }])
  assert.deepStrictEqual(await si.networkInterfaces(), [{ iface: 'eth0' }])
  assert.strictEqual(asked.network, 1)
  freshStart()
  await si.networkInterfaces()
  assert.strictEqual(asked.network, 0)
  assert.deepStrictEqual(await si.networkInterfaces('default'), { which: 'default' })
  const { networkInterfaces } = os
  os.networkInterfaces = () => ({ wifi: [{ address: '10.0.0.9' }] })
  try {
    await si.networkInterfaces()
  } finally {
    os.networkInterfaces = networkInterfaces
  }
  assert.strictEqual(asked.network, 2)
})

test('Visual Studio is found in the same folders as the original finds', async () => {
  const make = (...parts) => fs.mkdirSync(path.join(tmp, ...parts), { recursive: true })
  for (const [base, year] of [['x86', '2019'], ['x64', '2019'], ['x64', '2022']]) {
    const edition = [base, 'Microsoft Visual Studio', year, 'BuildTools']
    make(...edition, 'VC', 'Auxiliary', 'Build')
    make(...edition, 'VC', 'Tools', 'MSVC', '14.29.30133', 'bin', 'Hostx64', 'x64')
    make(...edition, 'VC', 'Tools', 'MSVC', '14.29.30133', 'bin', 'Hostx86', 'x86')
    make(...edition, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake', 'CMake', 'bin')
  }
  process.env['ProgramFiles(x86)'] = path.join(tmp, 'x86')
  process.env.ProgramFiles = path.join(tmp, 'x64')
  const original = new (load('./kernel/bin/vs'))()
  original.kernel = { bin: { exists: async (dir) => fs.existsSync(dir) } }
  const sorted = (found) => Object.fromEntries(Object.entries(found)
    .map(([name, dirs]) => [name, dirs.map((dir) => path.resolve(dir)).sort()]))
  const expected = sorted(await original.getpaths())
  assert.strictEqual(expected.CL_PATH.length, 2)
  assert.deepStrictEqual(sorted(await require('.').visualStudioPaths()), expected)
})

test('pinokiod loads its tools with the shortcuts in place', async () => {
  freshStart()
  const Loader = load('./kernel/loader')
  const loaded = async (name) => (await new Loader().load(path.join(root, 'kernel', 'bin', name))).resolved
  assert.strictEqual((await loaded('vs.js')).getpaths, require('.').visualStudioPaths)
  assert.strictEqual(typeof await (await loaded('registry.js')).installed(), 'boolean')
})
