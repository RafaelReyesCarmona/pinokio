// What the tray needs from upstream. Run it after merging a new upstream
// version: a failure names what was renamed or removed.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')

const root = path.resolve(__dirname, '..', '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const daemon = (file) => read(path.join('node_modules', 'pinokiod', file))

const has = (name, source, pattern) => test(name, () => {
  assert.match(source(), pattern)
})

has('main.js loads the tray before anything else', () => read('main.js'), /^require\('\.\/tray'\)/)
has('updates come from this fork', () => read('package.json'), /"owner": "RafaelReyesCarmona"/)
has('the original release workflow stays off in this fork', () => read('.github/workflows/build.yml'), /create-release:\s+if: github\.repository == 'pinokiocomputer\/pinokio'/)
for (const file of ['full.js', 'minimal.js']) {
  // window.js answers these; anything else needs an answer there too.
  test(`${file} only uses the parts of pinokiod that the window stands in for`, () => {
    const known = ['running', 'port', 'start', 'theme', 'colors', 'kernel', 'kernel.homedir', 'kernel.path',
      'kernel.kill', 'kernel.shell.reset', 'kernel.store.get']
    const used = read(file).split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n')
      .match(/\bpinokiod(\.\w+)+/g) || []
    assert(used.length > 0)
    assert.deepStrictEqual([...new Set(used.map((use) => use.slice('pinokiod.'.length)))].filter((use) => !known.includes(use)), [])
  })
  has(`${file} loads pinokiod by name`, () => read(file), /require\(['"]pinokiod['"]\)/)
}
has('the splash is closed before the main window opens', () => read('full.js'), /closeSplashWindow\(\)\s+PORT = pinokiod\.port/)
has('the icon is packaged', () => read('package.json'), /\{ "from": "tray\/host\/bin", "to": "tray" \}/)
has('full.js quits on window-all-closed', () => read('full.js'), /app\.on\('window-all-closed'/)
has('full.js shows the window on second-instance', () => read('full.js'), /app\.on\('second-instance'/)
has('full.js opens pinokio: links from second-instance', () => read('full.js'), /startsWith\('pinokio:'\)/)
has('minimal.js opens the browser on second-instance', () => read('minimal.js'), /app\.on\('second-instance'/)
has('minimal.js sets its own tray menu', () => read('minimal.js'), /tray\.setContextMenu\(/)

has('pinokiod: start()', () => daemon('server/index.js'), /^  async start\(options\)/m)
has('pinokiod: composeAnywhereLaunch()', () => daemon('server/index.js'), /^  async composeAnywhereLaunch\(\{ id, href \}/m)
has('pinokiod: anywhereMenu()', () => daemon('server/index.js'), /^  async anywhereMenu\(api, repoPath\)/m)
has('pinokiod: POST /pinokio/delete', () => daemon('server/index.js'), /app\.post\("\/pinokio\/delete"/)
has('pinokiod: GET /pinokio/browser/:name', () => daemon('server/index.js'), /app\.get\("\/pinokio\/browser\/:name"/)
for (const method of ['listApps', 'launcher_path', 'stop', 'process']) {
  has(`pinokiod: api.${method}()`, () => daemon('kernel/api/index.js'), new RegExp(`^  async ${method}\\(`, 'm'))
}
has('pinokiod: api.listen()', () => daemon('kernel/api/index.js'), /^  listen\(name, ondata\)/m)
has('pinokiod: api.running', () => daemon('kernel/api/index.js'), /this\.running = \{\}/)
has('pinokiod: shell.reset()', () => daemon('kernel/shells.js'), /^  reset\(/m)
for (const name of ['onquit', 'onrestart', 'onrefresh', 'browser']) {
  has(`pinokiod: start({ ${name} })`, () => daemon('server/index.js'), new RegExp(`this\\.${name} = options\\.${name}`))
}
has('pinokiod: POST /restart starts again in the same process', () => daemon('server/index.js'), /app\.post\("\/restart"/)
has('pinokiod: POST /onrestart', () => daemon('server/index.js'), /app\.post\("\/onrestart"/)
has('pinokiod: running(port)', () => daemon('server/index.js'), /^  (async )?running\(/m)
