// Runs the real command, without a terminal and without the internet.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import WebTorrent from 'webtorrent'
import { carryOn, start, stop } from '../src/background.js'
import { receive, send } from '../src/inbox.js'
import { Engine } from '../src/engine.js'

const cli = path.join(import.meta.dirname, '..', 'src', 'cli.js')
const offline = { dht: false, tracker: false, lsd: false, utPex: false, natUpnp: false, natPmp: false, utp: false }
const dead = c => `magnet:?xt=urn:btih:${c.repeat(40)}&dn=${c}-quartz`
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'torrent-background-'))
const content = randomBytes(300_000)
let seeder, magnet

before(async () => {
  seeder = new WebTorrent(offline)
  const seed = await new Promise(resolve => seeder.seed(content, { name: 'demo.bin', announce: [] }, resolve))
  magnet = `magnet:?xt=urn:btih:${seed.infoHash}&dn=demo&x.pe=127.0.0.1:${seeder.torrentPort}`
})
after(async () => {
  await new Promise(resolve => seeder.destroy(resolve))
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

let n = 0
function setup (t) {
  const home = path.join(tmp, `home${n++}`)
  const run = (...args) => new Promise(resolve => {
    const env = { ...process.env, TORRTOP_HOME: path.relative(tmp, home), TORRTOP_OFFLINE: '1' }
    execFile(process.execPath, [cli, ...args], { env, cwd: tmp, timeout: 40_000 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, text: stdout + stderr }))
      .stdin.end()
  })
  t.after(() => run('--stop'))
  const lock = path.join(home, 'lock')
  const entries = () => JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).entries
  return { home, run, lock, entries }
}
async function until (check, what) {
  const end = Date.now() + 20_000
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

test('downloads in the background, and stops by itself when there is nothing left', async t => {
  const { run, lock, entries } = setup(t)
  const { code, text } = await run('--background', magnet, '-o', 'saved')
  assert.equal(code, 0, text)
  assert.match(text, /in the background/)
  await until(() => !fs.existsSync(lock), 'the end')
  assert.ok(fs.readFileSync(path.join(tmp, 'saved', 'demo.bin')).equals(content))
  assert.equal(entries()[0].status, 'done')
  assert.match((await run('--status')).text, /Not running[^]*demo\.bin[^]*Finished/)
})

test('takes more links, says how it goes, and stops when asked', async t => {
  const { run, lock, entries } = setup(t)
  await run('--background', dead('a'))
  assert.match(fs.readFileSync(lock, 'utf8'), /^\d+ background$/)
  for (const args of [[dead('b')], ['--background', dead('c')]]) {
    const { code, text } = await run(...args)
    assert.equal(code, 0, text)
    assert.match(text, /Sent/)
  }
  await until(() => entries().length === 3, 'three links')
  assert.ok(entries().every(e => e.autoAll), 'nobody is there to choose files')
  assert.match((await run('--status')).text, /in the background[^]*a-quartz[^]*b-quartz/)
  assert.match((await run()).text, /already running in the background/i)
  const { code, text } = await run('--stop')
  assert.equal(code, 0)
  assert.match(text, /Stopped/)
  assert.ok(!fs.existsSync(lock))
  assert.equal(entries().length, 3)
  assert.match((await run('--stop')).text, /Not running/)
})

test('goes on with what was there, under the limits saved in the app', async t => {
  const { home, run } = setup(t)
  fs.mkdirSync(home)
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ down: 50_000, up: -1, slow: false }))
  assert.match((await run('--background')).text, /Nothing to download/)
  const began = Date.now()
  await run('--background', magnet, '-o', 'limited')
  await until(() => !fs.existsSync(path.join(home, 'lock')), 'the end')
  assert.ok(Date.now() - began > 3000, 'it was limited')
})

test('says at once when a link is wrong', async t => {
  const { run, lock } = setup(t)
  const { code, text } = await run('--background', 'missing.torrent')
  assert.equal(code, 1)
  assert.match(text, /File not found/)
  assert.ok(!fs.existsSync(lock))
})

test('without a terminal it still needs --background to start', async t => {
  const { code, text } = await setup(t).run(dead('a'))
  assert.equal(code, 1)
  assert.match(text, /terminal window.*--background/)
})

// Starts the second process directly, as the window does when it closes.
async function direct (t, items) {
  const { home, lock, run, entries } = setup(t)
  const inbox = path.join(home, 'inbox')
  fs.mkdirSync(inbox, { recursive: true })
  for (const list of items) send(inbox, { items: list })
  process.env.TORRENT_OFFLINE = '1' // the older name, which still has to work
  t.after(() => { delete process.env.TORRENT_OFFLINE })
  const session = { dir: path.join(tmp, 'direct'), max: 1, share: false, limits: { down: 70_000, up: -1, slow: false } }
  const launch = () => start({ cli, home, lock, session })
  return { home, lock, inbox, run, entries, session, launch }
}

test('a stop request right after starting is heard, an old one is not', async t => {
  const { home, lock, launch, entries } = await direct(t, [[dead('a')]])
  fs.writeFileSync(path.join(home, 'stop'), '')
  await launch()
  await until(() => fs.existsSync(path.join(home, 'state.json')) && entries().length, 'the link')
  assert.ok(fs.existsSync(lock), 'the old request does not count')
  assert.ok(await stop({ home, lock }))
  await launch()
  assert.ok(await stop({ home, lock }))
})

test('links that were still being added wait for the next copy', async t => {
  let asked = false
  const server = http.createServer(() => { asked = true }) // never answers
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const slow = `http://127.0.0.1:${server.address().port}/x.torrent`
  const { home, lock, inbox, launch, run } = await direct(t, [[slow, dead('a')], [dead('b')]])
  await launch()
  await until(() => asked, 'the request')
  assert.ok(await stop({ home, lock }))
  assert.match((await run('--background')).text, /Downloading in the background/, 'waiting links are something to do')
  await stop({ home, lock })
  const left = receive(inbox)
  assert.deepEqual(left.flatMap(m => m.items).sort(), [slow, dead('a'), dead('b')].sort())
  assert.ok(left.every(m => m.options.all))
})

test('a magnet link from the window is downloaded when its details arrive in the background', async t => {
  const { home, lock, launch, session } = await direct(t, [])
  const window = new Engine({ home, dir: session.dir, client: offline })
  const e = await window.add(magnet.replace(/&x\.pe.*/, ''))
  e.magnet = magnet
  await window.close()
  session.limits.down = -1
  await launch()
  await until(() => !fs.existsSync(lock), 'the end')
  assert.ok(fs.readFileSync(path.join(session.dir, 'demo.bin')).equals(content))
})

test('says so when a torrent is already in the list', async t => {
  const { run, lock, home, entries } = setup(t)
  await run('--background', dead('a'))
  // The command returns when the copy has started, just before it saves the link.
  await until(() => fs.existsSync(path.join(home, 'state.json')) && entries().length, 'the link')
  let { code, text } = await run('--background', dead('a'))
  assert.equal(code, 0, text)
  assert.match(text, /Already in your list: a-quartz \(Finding torrent details\)/)
  assert.doesNotMatch(text, /Sent/)
  await run('--stop')
  fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify({ version: 1, entries: entries().map(e => ({ ...e, status: 'paused' })) }))
  ;({ code, text } = await run('--background', dead('a')))
  assert.equal(code, 0, text)
  assert.match(text, /Already in your list: a-quartz \(Paused\)/)
  assert.doesNotMatch(text, /Downloading in/)
  assert.ok(!fs.existsSync(lock))
})

test('a window keeps the options of the background copy, unless given again', async t => {
  const { home, lock, launch, session } = await direct(t, [[dead('a')]])
  await launch()
  await stop({ home, lock })
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'session.json'), 'utf8'))
  assert.deepEqual(saved, session)
  const usual = { dir: '/usual', max: 3, share: false }
  assert.deepEqual(carryOn(saved, {}, usual), { dir: session.dir, max: 1, share: false, goal: null, limits: session.limits })
  assert.deepEqual(carryOn(saved, { dir: '/new', max: 5, share: true }, usual), { dir: '/new', max: 5, share: true, goal: null, limits: session.limits })
  assert.deepEqual(carryOn(null, {}, usual), { ...usual, goal: null, limits: undefined })
  assert.deepEqual(carryOn({ dir: 5, max: 'x', goal: { ratio: -1 } }, {}, usual), { ...usual, goal: null, limits: undefined })
  // A goal is kept like the rest, and --share alone (a goal of null) gives it up.
  const sharing = { ...saved, share: true, goal: { ratio: 2 } }
  assert.deepEqual(carryOn(sharing, {}, usual).goal, { ratio: 2 })
  assert.deepEqual(carryOn(sharing, { share: true, goal: null }, usual).goal, null)
  assert.deepEqual(carryOn(sharing, { share: true, goal: { hours: 6 } }, usual).goal, { hours: 6 })
})

test('shares until its goal in the background, then stops by itself', async t => {
  const { home, run, lock, entries } = setup(t)
  const { code, text } = await run('--background', magnet, '-o', 'goal', '--share-until', '0.001h')
  assert.equal(code, 0, text)
  await until(() => fs.existsSync(path.join(home, 'state.json')) && entries().some(e => e.status === 'seeding'), 'sharing')
  assert.match((await run('--status')).text, /Finished, sharing for 0\.001 hours/)
  await until(() => !fs.existsSync(lock), 'the end')
  const [e] = entries()
  assert.deepEqual([e.status, e.share, e.goal], ['done', false, { hours: 0.001 }])
  assert.match(fs.readFileSync(path.join(home, 'background.log'), 'utf8'), /Stopped sharing at its goal \(0\.001h\): demo\.bin/)
})

test('a goal that cannot be read is refused at once', async t => {
  const { run } = setup(t)
  const { code, text } = await run('--share-until', 'soon', dead('a'))
  assert.equal(code, 1)
  assert.match(text, /--share-until: Type a goal such as 1x/)
})
