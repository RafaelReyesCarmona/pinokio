// Every call the tray makes into pinokiod lives in this file. If an upstream
// release renames something, this is the only place that has to change, and
// tray/test/contract.test.js says which name went missing.
const fs = require('fs')
const path = require('path')

const STOP_TIMEOUT = 15000
const LOCKED = 423

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const isInside = (dir, candidate) => {
  const relative = path.relative(dir, candidate)
  return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative)
}

class Apps {
  constructor(pinokiod, { fetch = globalThis.fetch, retryDelay = 2000 } = {}) {
    this.pinokiod = pinokiod
    this.fetch = fetch
    this.retryDelay = retryDelay
    this.watchers = new Set()
  }

  watch(watcher) {
    this.watchers.add(watcher)
    // Pinokio makes a new api when it restarts itself. One listener for each:
    // api.unlisten() leaves an undefined listener that api.ondata() then calls.
    if (this.listening === this.api) return
    this.listening = this.api
    this.api.listen('tray', (packet) => {
      for (const watcher of [...this.watchers]) watcher(packet)
    })
  }

  get api() {
    return this.pinokiod.kernel.api
  }

  get url() {
    return `http://localhost:${this.pinokiod.port}`
  }

  dir(id) {
    const root = this.pinokiod.kernel.path('api')
    const dir = path.resolve(root, String(id || ''))
    // never let an odd id reach the api root or anything outside it
    if (!id || path.dirname(dir) !== root || path.basename(dir) !== id) {
      throw new Error(`Invalid app: ${id}`)
    }
    return dir
  }

  pagePath(id) {
    return `browser/${encodeURIComponent(id)}`
  }

  runningKeys(id) {
    const dir = this.dir(id)
    return Object.entries(this.api.running || {})
      .filter(([key, value]) => value && isInside(dir, key.split('?')[0]))
      .map(([key]) => key)
  }

  isRunning(id) {
    return this.runningKeys(id).length > 0
  }

  async updateScript(id) {
    const root = await this.api.launcher_path(id)
    return ['update.js', 'update.json']
      .map((name) => path.resolve(root, name))
      .find((file) => fs.existsSync(file)) || null
  }

  async list() {
    const entries = await this.api.listApps()
    return Promise.all(entries.map(async (entry) => ({
      id: entry.id,
      name: entry.title || entry.id,
      running: this.isRunning(entry.id),
      canUpdate: !!(await this.updateScript(entry.id)),
    })))
  }

  // Runs the launcher's default menu entry, as Pinokio itself does when it
  // launches an app remotely. Returns "started", or "page" when the app needs
  // the user (not installed yet, or no default entry), or { url }.
  async start(id, onError) {
    const dir = this.dir(id)
    const server = this.pinokiod
    if (typeof server.composeAnywhereLaunch !== 'function' || typeof server.anywhereMenu !== 'function') {
      return 'page'
    }
    const menu = await server.anywhereMenu(this.api, await this.api.launcher_path(id))
    const target = menu.find((item) => item.default)
    if (!target || /(^|\/)(install|reset|update)\.(js|json)(\?|$)/i.test(target.href)) {
      return 'page'
    }
    if (onError) this.watchStart(dir, onError)
    const { status, body } = await server.composeAnywhereLaunch({ id })
    if (status !== 200) throw new Error((body && body.error) || `HTTP ${status}`)
    if (body.action === 'started') return 'started'
    if (body.action === 'open' && body.url) return { url: body.url }
    return 'page'
  }

  // Reports the first error of the app until it stops.
  watchStart(dir, onError) {
    const watcher = ({ id, type, data } = {}) => {
      if (typeof id !== 'string' || !isInside(dir, id.split('?')[0])) return
      if (type !== 'error' && type !== 'disconnect') return
      this.watchers.delete(watcher)
      if (type === 'error') onError(data)
    }
    this.watch(watcher)
  }

  async stop(id) {
    for (const key of this.runningKeys(id)) {
      await this.api.stop({ params: { id: key } })
    }
    const deadline = Date.now() + STOP_TIMEOUT
    while (this.isRunning(id)) {
      if (Date.now() > deadline) return false
      await delay(200)
    }
    return true
  }

  // Runs the app's own update script and resolves when it has finished.
  async update(id) {
    const script = await this.updateScript(id)
    if (!script) throw new Error(`No update script: ${id}`)
    let watcher
    const finished = new Promise((resolve, reject) => {
      watcher = ({ id: source, type, data } = {}) => {
        if (source !== script) return
        if (type === 'error') reject(new Error(String(data)))
        if (type === 'disconnect') resolve()
      }
      this.watch(watcher)
    })
    finished.catch(() => {})
    try {
      if (this.api.logSessions && typeof this.api.logSessions.reserveLaunch === 'function') {
        await this.api.logSessions.reserveLaunch(script)
      }
      if (typeof this.pinokiod.kernel.clearLog === 'function') {
        await this.pinokiod.kernel.clearLog(script)
      }
      const result = await this.api.process({ uri: script })
      if (result && result.launch_requirements) {
        throw new Error(result.launch_requirements.reason || result.launch_requirements.action)
      }
      await finished
    } finally {
      this.watchers.delete(watcher)
    }
  }

  // Same request as the Delete button in Pinokio's own page. Windows can hold
  // files for a moment after the app stops, so a "locked" answer is retried.
  async remove(id) {
    this.dir(id)
    for (let attempt = 1; ; attempt++) {
      const response = await this.fetch(`${this.url}/pinokio/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: id }),
      })
      const body = await response.json()
      if (body.success) return
      if (response.status === LOCKED && attempt < 4) {
        await delay(this.retryDelay)
        continue
      }
      const { error } = body
      if (error && error.target) {
        const names = (error.blockers || []).map((b) => b.name || b.pid).filter(Boolean)
        throw new Error([error.causeCode || error.code, error.target, ...names].join('\n'))
      }
      throw new Error(typeof error === 'string' ? error.split('\n')[0] : `HTTP ${response.status}`)
    }
  }

  stopShells() {
    const { shell } = this.pinokiod.kernel
    if (shell && typeof shell.reset === 'function') shell.reset()
  }
}

module.exports = { Apps }
