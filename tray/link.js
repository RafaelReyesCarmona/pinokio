// How the pieces talk: one JSON message per line. The window and the engine use
// a named pipe; the engine and the Rust icon use the engine's stdin and stdout.
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

// Marks our lines in the engine's stdout, where pinokiod also writes.
const MARK = '@tray '

// Electron's userData folder, for the parts that run without Electron.
const dataDir = () => process.env.PINOKIO_TRAY_DATA ||
  path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'Pinokio')

// One per user and data folder.
const address = () => {
  const id = crypto.createHash('sha256').update(`${os.homedir()}\n${dataDir()}`).digest('hex').slice(0, 16)
  return process.platform === 'win32' ? `\\\\.\\pipe\\pinokio-${id}` : path.join(os.tmpdir(), `pinokio-${id}.sock`)
}

const receive = (stream, onMessage) => {
  let rest = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop()
    for (const line of lines) {
      if (!line.trim()) continue
      let message
      try {
        message = JSON.parse(line)
      } catch (_) {
        continue
      }
      onMessage(message)
    }
  })
}

const send = (stream, message) => {
  if (stream && !stream.destroyed && stream.writable) stream.write(`${JSON.stringify(message)}\n`)
}

// Same file format as electron-store, which only works inside Electron.
class JsonStore {
  constructor({ name = 'config', defaults = {} } = {}) {
    this.file = path.join(dataDir(), `${name}.json`)
    this.defaults = defaults
  }

  get store() {
    try {
      return { ...this.defaults, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) }
    } catch (_) {
      return { ...this.defaults }
    }
  }

  get(key) {
    return this.store[key]
  }

  set(key, value) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, JSON.stringify({ ...this.store, [key]: value }, null, 2))
  }

  delete(key) {
    const next = this.store
    delete next[key]
    fs.writeFileSync(this.file, JSON.stringify(next, null, 2))
  }
}

module.exports = { MARK, address, receive, send, JsonStore }
