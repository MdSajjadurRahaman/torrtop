#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { carryOn, handOver, sessionFile, start, stop, work, working } from './background.js'
import { bytes, clean, truncate, unfinished } from './format.js'
import { GOAL_ADVICE, goalWords, readGoal, validGoal } from './goal.js'
import { dataFolder, fromEnv } from './home.js'
import { send, waiting } from './inbox.js'
import { ADVICE, readLimit, savedLimits } from './limits.js'
import { holder, release, take } from './lock.js'
import { expandHome, writeAtomic } from './system.js'
import { inLine, LABEL } from './view.js'

const USAGE = `torrtop: download torrents in your terminal

  torrtop                      open the app
  torrtop <link or file> ...   open it and add these
                               (or hand them to the copy already running)

  -o, --output <folder>   where to save (default: ~/Downloads/torrents)
  -y, --all               download every file without asking
      --max <number>      downloads at the same time (default: 3)
      --down <speed>      download limit, for example 5M or 500k
      --up <speed>        upload limit (press l in the app to change both)
      --share             keep sharing new torrents after they finish
      --share-until <goal>
                          or share them until a goal: 1x stops once it has
                          uploaded as much as it downloaded, 24h after a day
                          (press s in the app to change it for one torrent)

  -b, --background        download without a window, every file of each torrent
      --status            show what is downloading
      --stop              stop the copy that runs in the background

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
      'share-until': { type: 'string' },
      background: { type: 'boolean', short: 'b' },
      status: { type: 'boolean' },
      stop: { type: 'boolean' },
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
  const n = readLimit(opts[name])
  if (n === null || n < 0) fail(`--${name}: ${ADVICE}`)
  return n
}
const max = Number(opts.max ?? 3)
if (!Number.isInteger(max) || max < 1) fail('--max needs a whole number of 1 or more')
const down = limit('down')
const up = limit('up')
// --share-until shares with a goal, --share alone without one.
const goal = opts['share-until'] === undefined ? undefined : readGoal(opts['share-until'])
if (goal === null) fail(`--share-until: ${GOAL_ADVICE}`)
const sharing = opts.share || goal ? true : undefined
const shareGoal = goal ?? (opts.share ? null : undefined)

let home
try { home = path.resolve(fromEnv('HOME') || dataFolder(os.homedir())) } catch (err) { fail(err.message) }
const inbox = path.join(home, 'inbox')
const lock = path.join(home, 'lock')
const settingsFile = path.join(home, 'settings.json')
const cli = fileURLToPath(import.meta.url)
const given = ['down', 'up'].filter(k => opts[k] !== undefined)
fs.mkdirSync(inbox, { recursive: true, mode: 0o700 })

// For testing: only talk to peers named in the link, never to the internet.
const client = fromEnv('OFFLINE')
  ? { dht: false, tracker: false, lsd: false, utPex: false, natUpnp: false, natPmp: false, utp: false }
  : {}
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }

// ---- the copy without a window, started by start() in background.js ----

const handed = fromEnv('SESSION') // what the window gave start() in background.js
if (opts.background && handed) {
  const { dir, max, share, goal, limits } = JSON.parse(handed)
  const held = take(lock, { background: true })
  if (!held) fail('Another copy is already running.')
  process.on('exit', () => release(lock))
  try { writeAtomic(sessionFile(home), handed) } catch {} // for the window that takes over
  const ended = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => ended.abort())
  process.on('SIGHUP', () => {}) // the terminal may close, that is the point
  const { Engine } = await import('./engine.js')
  const engine = new Engine({ home, dir, max, share, goal, unclean: held.unclean, client })
  engine.setLimits(limits)
  const crash = err => {
    try { engine.save() } catch {}
    console.error(err)
    process.exit(1)
  }
  process.on('uncaughtException', crash)
  process.on('unhandledRejection', crash)
  engine.on('fatal', crash)
  await work(engine, { home, inbox, signal: ended.signal })
  await engine.close()
  process.exit(0)
}

// ---- questions about the running copy ----

let held = holder(lock)
if (opts.status) {
  console.log(!held ? 'Not running.' : held.background ? 'Running in the background.' : 'Open in another window.')
  const entries = readJson(path.join(home, 'state.json'))?.entries ?? []
  for (const e of entries) {
    const percent = e.size && !['done', 'seeding'].includes(e.status) ? `, ${Math.floor(e.got / e.size * 100)}% of ${bytes(e.size)}` : ''
    const until = e.status === 'seeding' && validGoal(e.goal) ? ` ${goalWords(e.goal)}` : ''
    console.log(`  ${truncate(clean(e.name), 60)}: ${e.status === 'queued' ? inLine(entries, e) : LABEL[e.status] ?? 'Unknown'}${percent}${until}`)
  }
  process.exit(0)
}
if (opts.stop) {
  if (held && !held.background) fail('It is open in another window. Press q there.')
  if (held && !await stop({ home, lock })) fail(`The background copy does not answer (process ${held.pid}).`)
  console.log(held ? 'Stopped. Progress is saved.' : 'Not running.')
  process.exit(0)
}

// These go along with links. Folders and files are relative to where this command runs.
const message = {
  items: positionals.map(p => fs.existsSync(p) ? path.resolve(p) : p),
  all: !!opts.all,
  dir: opts.output ? path.resolve(expandHome(opts.output)) : undefined,
  share: sharing,
  goal: shareGoal
}
function sent () {
  console.log('Sent to the copy that is already running.')
  const ignored = ['max', 'down', 'up'].filter(k => opts[k] !== undefined).map(k => `--${k}`)
  if (ignored.length) console.log(`Not applied: ${ignored.join(', ')}. Those are set when the app starts. Press l in the app to change speed limits.`)
  process.exit(0)
}

if (held && !held.background) {
  if (!positionals.length) fail('Already running in another window.')
  send(inbox, message)
  sent()
}

const usual = { dir: path.join(os.homedir(), 'Downloads', 'torrents'), max: 3, share: false }

// ---- starting without a window ----

const terminal = process.stdin.isTTY && process.stdout.isTTY
if (opts.background || (held && !terminal)) {
  if (held && !positionals.length) {
    console.log('Already running in the background. Use torrtop --status or torrtop --stop.')
    process.exit(0)
  }
  // Nobody would see there what is wrong with a link, so find out here.
  const { load } = await import('./engine.js')
  const good = []
  const listed = readJson(path.join(home, 'state.json'))?.entries ?? []
  let known = 0
  for (const item of message.items) {
    try {
      if (!/^https?:/i.test(item)) {
        const { parsed } = await load(item)
        const same = listed.find(e => e.hash === parsed.infoHash)
        if (same) {
          known++
          const still = ['paused', 'choosing', 'error'].includes(same.status)
          console.log(`Already in your list: ${truncate(clean(same.name), 60)} (${LABEL[same.status] ?? 'Unknown'}).${still ? ' Run torrtop to go on with it.' : ''}`)
          continue
        }
      }
      good.push(item)
    } catch (err) { console.error(`Not added: ${err.message}`) }
  }
  if (positionals.length && !good.length && (held || !known)) process.exit(known ? 0 : 1)
  message.items = good
  if (held && await handOver(message, { inbox, lock })) sent()
  if (!good.length && !waiting(inbox) && !working(listed)) {
    console.log('Nothing to download.')
    process.exit(0)
  }
  if (good.length) send(inbox, message)
  const limits = { down, up, ...savedLimits(readJson(settingsFile), given) }
  await goOn({ dir: message.dir ?? usual.dir, max, share: !!sharing, goal: shareGoal ?? null, limits })
  console.log('Downloading in the background. Run torrtop to see it, or torrtop --stop to stop.')
  process.exit(0)
}

async function goOn (session) {
  try { await start({ cli, home, lock, session }) } catch (err) { fail(err.message) }
}

// ---- starting with a window ----

if (!terminal) fail('This needs to run in a terminal window. Add --background to download without one.')
let before = null
if (held) {
  console.log('Taking over from the background...')
  if (!await stop({ home, lock })) fail(`The background copy does not answer (process ${held.pid}).`)
  before = readJson(sessionFile(home))
}
held = take(lock)
if (!held) fail('Already running in another window.')
process.on('exit', () => release(lock))

const [{ Engine }, { App }] = await Promise.all([import('./engine.js'), import('./app.js')])
const session = carryOn(before, { dir: message.dir, max: opts.max && max, share: message.share, goal: message.goal }, usual)
const engine = new Engine({ home, dir: session.dir, max: session.max, share: session.share, goal: session.goal, down, up, unclean: held.unclean, client })
const app = new App(engine, { settingsFile, inbox, given, limits: session.limits })

app.onQuit = async ({ background } = {}) => {
  process.stdout.write('Saving...\r')
  await engine.close()
  if (engine.unsaved) {
    process.stdout.write('The latest progress could not be saved. Check that the disk is not full.\n')
    process.exit(0)
  }
  if (background) {
    release(lock)
    await goOn({ dir: engine.dir, max: engine.max, share: engine.share, goal: engine.goal, limits: engine.limits })
    process.stdout.write('Going on in the background. Run torrtop to see it, or torrtop --stop to stop.\n')
    const waiting = engine.entries.filter(e => e.status === 'choosing').length
    if (waiting) process.stdout.write(`${waiting} ${waiting === 1 ? 'waits' : 'wait'} until you choose the files in the app.\n`)
    process.exit(0)
  }
  const n = unfinished(engine.entries)
  process.stdout.write(`Progress saved. ${n ? `${n} ${n === 1 ? 'download is' : 'downloads are'} stopped until you run torrtop again.` : 'Run torrtop again to continue.'}\n`)
  process.exit(0)
}
const crash = err => {
  app.restore?.()
  try { engine.save() } catch {}
  process.stderr.write(`torrtop stopped because of a problem: ${err?.stack ?? err}\n`)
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
