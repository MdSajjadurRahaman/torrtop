#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { parseSize } from './format.js'
import { expandHome, isRunning } from './system.js'

const USAGE = `torrent: download torrents in your terminal

  torrent                      open the app
  torrent <link or file> ...   open it and add these
                               (or hand them to the copy already running)

  -o, --output <folder>   where to save (default: ~/Downloads/torrents)
  -y, --all               download every file without asking
      --max <number>      downloads at the same time (default: 3)
      --down <speed>      download limit, for example 5M or 500k
      --up <speed>        upload limit
      --share             keep sharing new torrents after they finish
  -h, --help              show this
  -v, --version           show the version`

function fail (message) {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

let args
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      all: { type: 'boolean', short: 'y' },
      max: { type: 'string' },
      down: { type: 'string' },
      up: { type: 'string' },
      share: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' }
    }
  })
} catch (err) { fail(`${err.message}\n\n${USAGE}`) }
const { values: opts, positionals } = args

if (opts.help) { console.log(USAGE); process.exit(0) }
if (opts.version) {
  console.log(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version)
  process.exit(0)
}

const limit = name => {
  if (opts[name] === undefined) return -1
  const n = parseSize(opts[name])
  if (!n) fail(`--${name} needs a speed such as 5M or 500k`)
  return n
}
const max = Number(opts.max ?? 3)
if (!Number.isInteger(max) || max < 1) fail('--max needs a whole number of 1 or more')
const down = limit('down')
const up = limit('up')

const home = process.env.TORRENT_HOME || path.join(os.homedir(), '.torrent-tui')
const inbox = path.join(home, 'inbox')
const lock = path.join(home, 'lock')
fs.mkdirSync(inbox, { recursive: true, mode: 0o700 })

function runningCopy () {
  let pid
  try { pid = Number(fs.readFileSync(lock, 'utf8')) } catch { return false }
  if (!pid || pid === process.pid) return false
  // The number may have been reused by another program since a crash.
  return isRunning(pid, /torrent|cli\.js/)
}

if (runningCopy()) {
  if (!positionals.length) fail('Already running in another window.')
  const items = positionals.map(p => fs.existsSync(p) ? path.resolve(p) : p)
  // These go along with the links. Folders are relative to where this command runs.
  const message = {
    items,
    all: !!opts.all,
    dir: opts.output ? path.resolve(expandHome(opts.output)) : undefined,
    share: opts.share ? true : undefined
  }
  const name = path.join(inbox, `${Date.now()}-${process.pid}`)
  fs.writeFileSync(`${name}.tmp`, JSON.stringify(message))
  fs.renameSync(`${name}.tmp`, `${name}.txt`)
  console.log('Sent to the copy that is already running.')
  const ignored = ['max', 'down', 'up'].filter(k => opts[k] !== undefined).map(k => `--${k}`)
  if (ignored.length) console.log(`Not applied: ${ignored.join(', ')}. Those are set when the app starts.`)
  process.exit(0)
}
if (!process.stdin.isTTY || !process.stdout.isTTY) fail('This needs to run in a terminal window.')
// A lock that nobody holds was left by a crash, a kill or a power cut.
const unclean = fs.existsSync(lock)
fs.writeFileSync(lock, String(process.pid))
process.on('exit', () => fs.rmSync(lock, { force: true }))

const [{ Engine }, { App }] = await Promise.all([import('./engine.js'), import('./app.js')])
const engine = new Engine({
  home, dir: opts.output ? expandHome(opts.output) : path.join(os.homedir(), 'Downloads', 'torrents'), max, share: !!opts.share, down, up, unclean,
  // For testing: only talk to peers named in the link, never to the internet.
  client: process.env.TORRENT_OFFLINE
    ? { dht: false, tracker: false, lsd: false, utPex: false, natUpnp: false, natPmp: false }
    : {}
})
const app = new App(engine, { settingsFile: path.join(home, 'settings.json'), inbox })

app.onQuit = async () => {
  process.stdout.write('Saving...\r')
  await engine.close()
  process.stdout.write(engine.unsaved
    ? 'The latest progress could not be saved. Check that the disk is not full.\n'
    : 'Progress saved. Run torrent again to continue.\n')
  process.exit(0)
}
const crash = err => {
  app.restore?.()
  try { engine.save() } catch {}
  process.stderr.write(`torrent stopped because of a problem: ${err?.stack ?? err}\n`)
  process.exit(1)
}
process.on('uncaughtException', crash)
process.on('unhandledRejection', crash)
engine.on('fatal', crash)
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => app.quit())

app.start()
engine.start()
for (const item of positionals) {
  await app.attempt(engine.add(item, { all: !!opts.all }))
}
