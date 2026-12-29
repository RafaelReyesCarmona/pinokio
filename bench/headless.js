// Runs pinokiod without Electron's windows and prints how long each phase takes.
// Usage: Pinokio.exe (ELECTRON_RUN_AS_NODE=1) headless.js <path of pinokiod> [install]
const t0 = performance.now()
const boot = Math.round(process.uptime() * 1000)
const out = (name, ms) => require('fs').writeSync(1, `@@ ${name} ${Math.round(ms)}\n`)
out('node_boot', boot)
const target = process.argv[2]
const Pinokiod = require(target)
out('require', performance.now() - t0)
if (process.env.BENCH_FLUSH) require('module').flushCompileCache?.()
const data = {}
const store = { store: data, get: (k) => data[k], set: (k, v) => { data[k] = v }, delete: (k) => { delete data[k] } }
const server = new Pinokiod({ port: 42000, agent: 'web', store, newsfeed: () => '', profile: () => '', site: 'https://pinokio.co', portal: 'https://pinokio.co', docs: '', install: '', discover_dark: '', discover_light: '' })
const time = (object, key, label) => {
  const original = object[key]
  if (typeof original !== 'function') return out(`missing_${label}`, -1)
  object[key] = function (...args) {
    const s = performance.now()
    const result = original.apply(this, args)
    Promise.resolve(result).catch(() => {}).then(() => out(label, performance.now() - s))
    return result
  }
}
const root = require('path').dirname(target.endsWith('.js') ? target : target + '/index.js')
const load = (p) => require(root + '/' + p)
time(load('kernel/bin/index.js').prototype, 'init', 'bin.init')
time(load('kernel/bin/index.js').prototype, 'refreshInstalled', 'bin.refreshInstalled')
time(load('kernel/shells.js').prototype, 'init', 'shell.init')
time(load('kernel/shells.js').prototype, 'ensureBracketedPasteSupport', 'shell.bracketedPaste')
time(load('kernel/git.js').prototype, 'init', 'git.init')
time(load('kernel/plugin.js').prototype, 'init', 'plugin.init')
time(load('kernel/prototype.js').prototype, 'init', 'proto.init')
const Sys = load('kernel/sysinfo.js').prototype
for (const k of ['init', 'gpus', 'system', 'cpu', 'os', 'audio', 'memory']) time(Sys, k, `sys.${k}`)
;(async () => {
  const s = performance.now()
  await server.start({ debug: true })
  out('start', performance.now() - s)
  out('server_ready_total', performance.now() - t0 + boot)
  await server.kernel.sysReady
  out('sys_ready_total', performance.now() - t0 + boot)
  if (process.argv[3] === 'install') {
    await server.background_startup_promise
    await server.kernel.bin.install({ params: { mode: 'dev' } }, (e) => { if (e && e.raw) process.stdout.write(e.raw) })
    out('installed', performance.now() - s)
    process.exit(0)
  }
})().catch((e) => { console.error(e); process.exit(1) })
