// Removes the waits that make Pinokio slow to start on Windows, without
// editing pinokiod: the slow answers are replaced from the outside, before the
// server is created. See README.md.
const { AsyncLocalStorage } = require('async_hooks')
const { execFile } = require('child_process')
const { createRequire } = require('module')
const fs = require('fs')
const os = require('os')
const path = require('path')

const REFRESH_DELAY = 30000 // let the user open an app before asking Windows again
const NETWORK_TTL = 60000
const DISPLAY_CLASS = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'

const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
const later = (ms, action) => setTimeout(action, ms).unref()

// reg.exe ends with an error when one subkey is protected; its output still counts.
const reg = (...args) => new Promise((resolve) => {
  execFile('reg', ['query', ...args], { windowsHide: true }, (_error, stdout) => resolve(stdout || ''))
})

// ---- answers kept between starts ---------------------------------------------

class Cache {
  constructor(file) {
    this.file = file
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8')) || {}
    } catch (_) {
      this.data = {}
    }
  }

  set(name, value) {
    this.data[name] = value
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const partial = `${this.file}.${process.pid}`
      fs.writeFileSync(partial, JSON.stringify(this.data))
      fs.renameSync(partial, this.file)
    } catch (error) {
      console.warn('[fast] could not save the startup cache', error.message)
    }
  }
}

// Changes whenever the graphics card, its driver, the processor, the memory,
// Windows or Pinokio change: then nothing kept from the last start is used.
const machineKey = async (version) => {
  const display = process.platform === 'win32'
    ? await Promise.all(['DriverDesc', 'DriverVersion'].map((name) => reg(DISPLAY_CLASS, '/s', '/v', name)))
    : []
  const cpus = os.cpus()
  return JSON.stringify([version, os.release(), os.arch(), cpus.length, cpus[0] && cpus[0].model, os.totalmem(), ...display])
}

const networkKey = () => JSON.stringify(Object.entries(os.networkInterfaces())
  .map(([name, list]) => [name, list.map((entry) => [entry.address, entry.netmask, entry.mac])]))

// ---- Visual Studio -------------------------------------------------------------

const folders = async (dir) => {
  try {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name))
  } catch (_) {
    return []
  }
}

// pinokiod walks the whole Visual Studio folder four times and keeps only what
// belongs to the 2019 version. Those folders are always in the same place.
const visualStudioPaths = async () => {
  const found = { MSVC_PATH: [], BUILD_PATH: [], CMAKE_PATH: [], CL_PATH: [] }
  const add = async (name, dir) => {
    if (await fs.promises.access(dir).then(() => true, () => false)) found[name].push(dir)
  }
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean)
  for (const root of roots) {
    for (const edition of await folders(path.join(root, 'Microsoft Visual Studio', '2019'))) {
      const tools = path.join(edition, 'VC', 'Tools', 'MSVC')
      await add('MSVC_PATH', tools)
      await add('BUILD_PATH', path.join(edition, 'VC', 'Auxiliary', 'Build'))
      await add('CMAKE_PATH', path.join(edition, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake', 'CMake', 'bin'))
      for (const version of await folders(tools)) await add('CL_PATH', path.join(version, 'bin', 'Hostx64', 'x64'))
    }
  }
  return found
}

const longPathsEnabled = async () => {
  const output = await reg('HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem', '/v', 'LongPathsEnabled')
  const match = /LongPathsEnabled\s+REG_DWORD\s+(\S+)/i.exec(output)
  return !!match && Number(match[1]) === 1
}

// ---- hooks ---------------------------------------------------------------------

const patchHardware = ({ si, Sysinfo, cache, version, refreshDelay }) => {
  const asking = new AsyncLocalStorage() // set while the real question is asked again
  const { graphics } = si
  let key
  const sameMachine = async () => {
    key = key || machineKey(version)
    const kept = cache.data.hardware
    return kept && kept.key === await key ? kept : null
  }

  // The same question is asked twice in one start: share the answer.
  let asked
  si.graphics = async (...args) => {
    if (!asking.getStore()) {
      const kept = await sameMachine()
      if (kept) return copy(kept.info.graphics)
      if (asked) return copy(await asked)
    }
    const answer = graphics.apply(si, args)
    asked = answer.catch(() => { asked = null; return graphics.apply(si, args) })
    return answer
  }

  const { init } = Sysinfo.prototype
  const keep = async (info) => {
    if (info && info.graphics) cache.set('hardware', { key: await key, info: copy(info) })
  }
  Sysinfo.prototype.init = async function (kernel) {
    const kept = await sameMachine()
    if (!kept) {
      await init.call(this, kernel)
      return keep(this.info)
    }
    this.kernel = kernel
    this.info = copy(kept.info)
    if (this.info.mem) {
      const free = os.freemem()
      Object.assign(this.info.mem, { free, available: free, used: this.info.mem.total - free })
    }
    // pinokiod reads kernel.sys.info again before every step of an app.
    later(refreshDelay, () => asking.run(true, async () => {
      try {
        const fresh = new Sysinfo()
        await init.call(fresh, kernel)
        this.info = fresh.info
        if (kernel.sys === this) await kernel.update_sysinfo()
        key = machineKey(version)
        await keep(fresh.info)
      } catch (error) {
        console.warn('[fast] could not refresh the hardware details', error)
      }
    }))
  }
}

const patchNetwork = ({ si, cache, refreshDelay }) => {
  const { networkInterfaces } = si
  let asking
  let checked = 0
  const ask = () => {
    asking = asking || (async () => {
      const key = networkKey()
      const list = await networkInterfaces.call(si)
      cache.set('network', { key, list })
      checked = Date.now()
      return list
    })().finally(() => { asking = null })
    return asking
  }
  si.networkInterfaces = async (...args) => {
    if (args.length > 0) return networkInterfaces.apply(si, args)
    const kept = cache.data.network
    if (!kept || kept.key !== networkKey()) return copy(await ask())
    if (Date.now() - checked > NETWORK_TTL) {
      checked = Date.now()
      later(refreshDelay, () => ask().catch(() => {}))
    }
    return copy(kept.list)
  }
}

const patchTools = (Loader) => {
  const { load } = Loader.prototype
  Loader.prototype.load = async function (file, ...rest) {
    const result = await load.call(this, file, ...rest)
    const mod = result && result.resolved
    if (!mod || path.basename(path.dirname(file)) !== 'bin') return result
    const name = path.basename(file)
    if (name === 'vs.js' && typeof mod.getpaths === 'function') mod.getpaths = visualStudioPaths
    if (name === 'registry.js' && typeof mod.installed === 'function') {
      mod.installed = async function (force) {
        if (force || !('_installed' in this)) this._installed = await longPathsEnabled()
        return this._installed
      }
    }
    return result
  }
}

const install = ({
  file = path.join(os.homedir(), '.pinokio', 'startup-cache.json'),
  refreshDelay = REFRESH_DELAY,
} = {}) => {
  const root = path.dirname(require.resolve('pinokiod/package.json'))
  const load = createRequire(path.join(root, 'package.json'))
  const { version } = load('./package.json')
  const si = load('systeminformation')
  const cache = new Cache(file)
  // Each one on its own: if upstream changes one, the others still help.
  const steps = {
    hardware: () => patchHardware({ si, Sysinfo: load('./kernel/sysinfo'), cache, version, refreshDelay }),
    network: () => patchNetwork({ si, cache, refreshDelay }),
    tools: () => patchTools(load('./kernel/loader')),
  }
  for (const [name, step] of Object.entries(steps)) {
    try {
      step()
    } catch (error) {
      console.warn(`[fast] ${name} keeps the original behaviour`, error)
    }
  }
}

module.exports = { install, visualStudioPaths, longPathsEnabled }
