// Starts a program several times and prints when each milestone happens.
const { spawn, execFileSync } = require('child_process')
const http = require('http')
const fs = require('fs')
const os = require('os')
const path = require('path')
const root = path.resolve(__dirname, '..')
const exe = path.join(root, 'dist-win32', 'win-unpacked', 'Pinokio.exe')
const asar = path.join(root, 'dist-win32', 'win-unpacked', 'resources', 'app.asar')
const pinokiod = path.join(asar, 'node_modules', 'pinokiod')
const host = path.join(root, 'bench', 'host', 'target', 'release', 'host.exe')
const headless = path.join(__dirname, 'headless.js')
const cache = path.join(os.tmpdir(), 'bench-cc')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const get = (url) => new Promise((resolve) => {
  const req = http.get(url, { timeout: 3000 }, (res) => {
    let s = ''; res.on('data', (d) => { s += d }); res.on('end', () => resolve(s))
  })
  req.on('error', () => resolve(null)); req.on('timeout', () => req.destroy())
})
const setMode = (mode) => {
  const dir = path.join(os.homedir(), '.pinokio')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'config.json')
  let o = {}; try { o = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
  o.mode = mode; o.home = process.env.PINOKIO_HOME
  fs.writeFileSync(file, JSON.stringify(o))
}
// Every process descended from pid, with memory and CPU.
const tree = (pid) => {
  const ps = `$a=Get-CimInstance Win32_Process | select ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount,KernelModeTime,UserModeTime; $a | ConvertTo-Json -Compress`
  const all = JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', ps], { maxBuffer: 1e8 }).toString())
  const ids = new Set([pid]); let grew = true
  while (grew) { grew = false; for (const p of all) if (!ids.has(p.ProcessId) && ids.has(p.ParentProcessId)) { ids.add(p.ProcessId); grew = true } }
  const mine = all.filter((p) => ids.has(p.ProcessId))
  const sum = (k) => mine.reduce((n, p) => n + Number(p[k]), 0)
  return { n: mine.length, names: mine.map((p) => p.Name).join(','), wsMB: Math.round(sum('WorkingSetSize') / 1e6), privMB: Math.round(sum('PrivatePageCount') / 1e6), cpuS: (sum('KernelModeTime') + sum('UserModeTime')) / 1e7 }
}
const run = async (name, file, args, { env = {}, cdp = false, windowed = false, settle = 0 } = {}) => {
  const watcher = windowed && spawn('powershell', ['-NoProfile', '-Command', `$n='${path.basename(file, '.exe')}'; [Console]::Out.WriteLine('up'); while($true){ if(Get-Process $n -ErrorAction SilentlyContinue | ?{$_.MainWindowHandle -ne 0}){ [Console]::Out.WriteLine('W '+[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()); break }; Start-Sleep -Milliseconds 20 }`])
  const m = {}
  let t0
  if (watcher) {
    await new Promise((r) => watcher.stdout.once('data', r))
    watcher.stdout.on('data', (d) => { const x = /W (\d+)/.exec(d); if (x) m.window = Number(x[1]) - t0 })
  }
  t0 = Date.now()
  const child = spawn(file, args, { env: { ...process.env, ...env }, cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] })
  const lines = []
  const seen = (d) => { for (const l of String(d).split(/\r?\n/)) { const x = /^@@ (.+)$/.exec(l); if (x) lines.push(x[1]) } }
  child.stdout.on('data', seen); child.stderr.on('data', () => {})
  while (Date.now() - t0 < 75000 && child.exitCode === null) {
    if (!m.port) { if (await get('http://localhost:42000/pinokio/startup_status')) m.port = Date.now() - t0 }
    else if (!m.sys) { const s = await get('http://localhost:42000/pinokio/startup_status'); if (s && /"sys_ready":true/.test(s)) m.sys = Date.now() - t0 }
    if (cdp && !m.page) { const s = await get('http://127.0.0.1:9333/json/list'); if (s && JSON.parse(s).some((p) => p.type === 'page' && /localhost:42000/.test(p.url))) m.page = Date.now() - t0 }
    if (m.port && m.sys && (!cdp || m.page)) break
    await sleep(25)
  }
  let a = {}, b = {}
  if (settle) try { await sleep(settle * 1000); a = tree(child.pid); const s = Date.now(); await sleep(10000); b = tree(child.pid); b.cpuPct = +((b.cpuS - a.cpuS) / ((Date.now() - s) / 1000) * 100).toFixed(1) } catch (e) { b = { error: e.message.slice(0, 200) } }
  console.log(`## ${JSON.stringify({ name, ...m, exit: child.exitCode, mem: { n: b.n, wsMB: b.wsMB, privMB: b.privMB, cpuPct: b.cpuPct, names: b.names, error: b.error }, phases: lines })}`)
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
  if (watcher) watcher.kill()
  await sleep(1500)
}
const asNode = { ELECTRON_RUN_AS_NODE: '1' }
const repeat = async (n, ...a) => { for (let i = 0; i < n; i++) await run(a[0], a[1], a[2], { ...a[3], settle: i === n - 1 ? 12 : 0 }) }
;(async () => {
  const cdpArg = ['--remote-debugging-port=9333']
  setMode('full')
  if (process.argv[2] === 'install') {
    const c = spawn(exe, [headless, pinokiod, 'install'], { env: { ...process.env, ...asNode }, stdio: 'inherit' })
    process.exitCode = await new Promise((r) => c.on('exit', r)); return
  }
  const w = { cdp: true, windowed: true }
  await run('full-first', exe, cdpArg, w)
  await repeat(4, 'full', exe, cdpArg, w)
  await repeat(2, 'hidden', exe, ['--tray-hidden'], {})
  setMode('minimal'); await repeat(2, 'minimal-hidden', exe, ['--tray-hidden'], {}); setMode('full')
  await repeat(3, 'headless', exe, [headless, pinokiod], { env: asNode })
  await run('cc-fill', exe, [headless, pinokiod], { env: { ...asNode, NODE_COMPILE_CACHE: cache, BENCH_FLUSH: '1' }})
  await repeat(3, 'headless-cc', exe, [headless, pinokiod], { env: { ...asNode, NODE_COMPILE_CACHE: cache } })
  const back = { BENCH_BACKEND: exe, BENCH_SCRIPT: headless, BENCH_TARGET: pinokiod, NODE_COMPILE_CACHE: cache }
  await repeat(4, 'rust-tray', host, ['tray'], { env: back })
  await repeat(3, 'rust-window', host, ['window'], { env: back })
})()
