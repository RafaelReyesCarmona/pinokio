// Preload: prints every child process and slow step with its start and duration.
// BENCH_FAST=1 also applies, from the outside, the changes the study proposes.
const cp = require('child_process'), fs = require('fs'), path = require('path')
const now = () => Math.round(process.uptime() * 1000)
const log = (s) => fs.writeSync(1, `@@ ${s}\n`)
const short = (f, a) => [f].concat(Array.isArray(a) ? a : []).join(' ').replace(/\s+/g, ' ').slice(-150)
for (const k of ['spawn', 'fork']) {
  const o = cp[k]
  cp[k] = function (f, a) { const s = now(); const c = o.apply(this, arguments); c.once('close', () => log(`t+${s} ${now() - s}ms ${k}: ${short(f, a)}`)); return c }
}
for (const k of ['exec', 'execFile']) {
  const o = cp[k]
  const w = function (f, a) { const s = now(); const c = o.apply(this, arguments); c.once('close', () => log(`t+${s} ${now() - s}ms ${k}: ${short(f, a)}`)); return c }
  Object.defineProperty(w, require('util').promisify.custom, { value: o[require('util').promisify.custom] })
  cp[k] = w
}
for (const k of ['execSync', 'execFileSync', 'spawnSync']) {
  const o = cp[k]
  cp[k] = function (f, a) { const s = now(); try { return o.apply(this, arguments) } finally { log(`t+${s} ${now() - s}ms SYNC ${k}: ${short(f, a)}`) } }
}
const M = require('module'), load = M._load
const done = new Set()
const step = (o, k, label) => { const f = o[k]; if (typeof f !== 'function') return; o[k] = function (...a) { const s = now(); const r = f.apply(this, a); Promise.resolve(r).catch(() => {}).then(() => { const d = now() - s; if (d >= 40) log(`t+${s} ${d}ms step ${label}`) }); return r } }
const cacheFile = path.join(process.env.PINOKIO_HOME, 'cache', 'sysinfo-bench.json')
M._load = function (q, p, m) {
  const x = load.apply(this, arguments)
  const file = (() => { try { return M._resolveFilename(q, p, m).replace(/\\/g, '/') } catch { return '' } })()
  if (!file.includes('/pinokiod/') || done.has(file)) return x
  const pick = /pinokiod\/kernel\/(bin\/\w[\w-]*|peer|sysinfo|index|shells|git|environment|info|template|api\/index|vars\/.*)\.js$/.exec(file)
  if (!pick) return x
  done.add(file)
  const target = typeof x === 'function' ? x.prototype : x
  if (process.env.BENCH_FAST) {
    if (pick[1] === 'sysinfo') {
      const init = target.init
      target.init = async function (kernel) {
        try { this.info = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); this.kernel = kernel; log(`t+${now()} 0ms sysinfo from cache`); return } catch {}
        await init.call(this, kernel); fs.writeFileSync(cacheFile, JSON.stringify(this.info))
      }
    }
    if (pick[1] === 'bin/registry') target.installed = function () { return this._i ??= new Promise((r) => cp.execFile('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem', '/v', 'LongPathsEnabled'], (e, o) => r(this._installed = /0x1/.test(o || '')))) }
  }
  if (target) for (const k of Object.getOwnPropertyNames(target)) { const d = Object.getOwnPropertyDescriptor(target, k); if (k !== 'constructor' && d.writable && typeof d.value === 'function' && d.value.constructor.name === 'AsyncFunction') step(target, k, `${pick[1]}.${k}`) }
  return x
}
