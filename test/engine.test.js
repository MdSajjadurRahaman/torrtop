import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import dgram from 'node:dgram'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import WebTorrent from 'webtorrent'
import { toTorrentFile } from 'parse-torrent'
import { Engine, normalizeInput } from '../src/engine.js'
import { App } from '../src/app.js'

// Everything here stays on this machine: no DHT, trackers or router mapping.
const offline = { dht: false, tracker: false, lsd: false, utPex: false, natUpnp: false, natPmp: false, utp: false }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'torrent-tui-'))
const data = { 'a.bin': randomBytes(3_000_000), 'sub/b.bin': randomBytes(2_000_000), 'c.txt': Buffer.from('hello') }
let seeder, seed, torrentPath, magnet, peer

before(async () => {
  const src = path.join(tmp, 'src', 'demo')
  for (const [name, buf] of Object.entries(data)) {
    fs.mkdirSync(path.dirname(path.join(src, name)), { recursive: true })
    fs.writeFileSync(path.join(src, name), buf)
  }
  seeder = new WebTorrent(offline)
  seed = await new Promise(resolve => seeder.seed(src, { announce: [], pieceLength: 32768 }, resolve))
  peer = `127.0.0.1:${seeder.torrentPort}`
  torrentPath = path.join(tmp, 'demo.torrent')
  fs.writeFileSync(torrentPath, seed.torrentFile)
  magnet = `magnet:?xt=urn:btih:${seed.infoHash}&dn=demo&x.pe=${peer}`
})
after(async () => {
  await new Promise(resolve => seeder.destroy(resolve))
  fs.rmSync(tmp, { recursive: true, force: true })
})

let n = 0
function setup (t, opts = {}) {
  const root = path.join(tmp, `run${n++}`)
  const make = (extra = {}) => {
    const engine = new Engine({ home: path.join(root, 'home'), dir: path.join(root, 'out'), client: offline, ...opts, ...extra })
    t.after(() => engine.close())
    return engine
  }
  return { make, out: path.join(root, 'out') }
}
function until (engine, check, ms = 15_000) {
  return new Promise((resolve, reject) => {
    const end = Date.now() + ms
    const timer = setInterval(() => {
      if (check()) { clearInterval(timer); resolve() } else if (Date.now() > end) {
        clearInterval(timer)
        reject(new Error('timed out: ' + JSON.stringify(engine.entries.map(e => [e.name, e.status, e.error]))))
      }
    }, 20)
  })
}
const same = (out, name) => assert.ok(fs.readFileSync(path.join(out, 'demo', name)).equals(data[name]), name)

test('downloads everything from a magnet link, intact', async t => {
  const { make, out } = setup(t)
  const engine = make()
  const e = await engine.add(magnet, { all: true })
  await until(engine, () => e.status === 'done')
  for (const name of Object.keys(data)) same(out, name)
  assert.equal(e.torrent, null, 'stops sharing when finished')
  await assert.rejects(engine.add(magnet), /Already in your list/)
})

test('downloads only the chosen files', async t => {
  const { make, out } = setup(t)
  const engine = make()
  const e = await engine.add(torrentPath)
  assert.equal(e.status, 'choosing')
  await assert.rejects(engine.choose(e, e.files.map(() => false)), /at least one/)
  const want = e.files.map(f => f.path.endsWith('b.bin'))
  e.peers = [peer]
  await engine.choose(e, want)
  await until(engine, () => e.status === 'done')
  same(out, 'sub/b.bin')
  const a = path.join(out, 'demo', 'a.bin')
  assert.ok(!fs.existsSync(a) || !fs.readFileSync(a).equals(data['a.bin']))
})

test('pauses, survives a restart and resumes where it stopped', async t => {
  const { make, out } = setup(t)
  const first = make({ down: 1_500_000 })
  const e = await first.add(torrentPath)
  e.peers = [peer]
  await first.choose(e, e.files.map(() => true))
  await until(first, () => e.torrent?.ready && e.torrent.downloaded > 700_000)
  await first.pause(e)
  assert.equal(e.status, 'paused')
  assert.ok(e.got > 0 && e.got < e.size)
  await first.close()

  const second = make()
  const r = second.entries[0]
  assert.equal(r.status, 'paused')
  r.peers = [peer]
  second.resume(r)
  const t2 = r.torrent
  await until(second, () => r.status === 'done')
  assert.ok(t2.received < 5_000_000 - 400_000, `downloaded ${t2.received} again`)
  for (const name of Object.keys(data)) same(out, name)
})

test('queues beyond the limit', async t => {
  const { make } = setup(t, { max: 1 })
  const engine = make()
  const a = await engine.add(torrentPath, { all: true })
  const other = toTorrentFile({ ...seed, info: { ...seed.info, name: Buffer.from('other') }, files: undefined })
  const p = path.join(tmp, 'other.torrent')
  fs.writeFileSync(p, other)
  const b = await engine.add(p, { all: true })
  assert.deepEqual([a.status, b.status], ['checking', 'queued'])
  await engine.pause(a)
  assert.equal(b.status, 'checking')
})

test('never overwrites an unrelated file with the same name', async t => {
  const { make, out } = setup(t)
  fs.mkdirSync(path.join(out, 'demo'), { recursive: true })
  fs.writeFileSync(path.join(out, 'demo', 'a.bin'), 'mine')
  const engine = make()
  const e = await engine.add(magnet, { all: true })
  // Peers found with the magnet are used once, so offer ours again after the move.
  const timer = setInterval(() => { if (e.dir !== out) e.torrent?.addPeer(peer) }, 50)
  t.after(() => clearInterval(timer))
  await until(engine, () => e.status === 'done')
  assert.equal(fs.readFileSync(path.join(out, 'demo', 'a.bin'), 'utf8'), 'mine')
  same(e.dir, 'a.bin')
})

test('removing keeps files unless asked, and only deletes its own', async t => {
  const { make, out } = setup(t)
  const engine = make()
  let e = await engine.add(magnet, { all: true })
  await until(engine, () => e.status === 'done')
  await engine.remove(e)
  same(out, 'a.bin')
  e = await engine.add(torrentPath, { all: true })
  await until(engine, () => e.status === 'done') // found on disk, no peers needed
  fs.writeFileSync(path.join(out, 'demo', 'notes.txt'), 'keep')
  await engine.remove(e, { deleteFiles: true })
  assert.deepEqual(fs.readdirSync(path.join(out, 'demo')), ['notes.txt'])
})

test('keeps hostile paths inside the download folder', async t => {
  const { make, out } = setup(t)
  const engine = make()
  const file = { length: 5, path: [Buffer.from('..'), Buffer.from('..'), Buffer.from('..'), Buffer.from('evil')] }
  const info = { name: Buffer.from('x'), 'piece length': 16384, pieces: Buffer.alloc(20), files: [file] }
  const p = path.join(tmp, 'evil.torrent')
  fs.writeFileSync(p, toTorrentFile({ info }))
  const e = await engine.add(p)
  assert.ok(engine.diskPaths(e)[0].startsWith(out + path.sep))
})

// Seeds one small file and returns a magnet link for it.
async function seedFile (name, body) {
  const buf = Buffer.from(body)
  buf.name = name
  const t = await new Promise(resolve => seeder.seed(buf, { name, announce: [] }, resolve))
  return `magnet:?xt=urn:btih:${t.infoHash}&dn=x&x.pe=${peer}`
}

// The storage library drops some characters from names. If we disagree with it
// about where a file lives, we could overwrite or delete somebody's own file.
for (const [name, victim] of [['no?tes.txt', 'notes.txt'], ['plan.', 'plan'], ['list ', 'list']]) {
  test(`a torrent named ${JSON.stringify(name)} leaves your ${victim} alone`, async t => {
    const { make, out } = setup(t)
    const mine = path.join(out, victim)
    fs.mkdirSync(out, { recursive: true })
    fs.writeFileSync(mine, 'mine')
    const engine = make()
    const e = await engine.add(await seedFile(name, `from a stranger: ${name}`), { all: true })
    const timer = setInterval(() => { if (e.dir !== out) e.torrent?.addPeer(peer) }, 50)
    t.after(() => clearInterval(timer))
    await until(engine, () => e.status === 'done')
    assert.equal(fs.readFileSync(mine, 'utf8'), 'mine', 'not overwritten')
    const [saved] = engine.diskPaths(e)
    assert.equal(fs.readFileSync(saved, 'utf8'), `from a stranger: ${name}`)
    await engine.remove(e, { deleteFiles: true })
    assert.equal(fs.readFileSync(mine, 'utf8'), 'mine', 'not deleted')
    assert.deepEqual(fs.readdirSync(out), [victim], 'nothing left behind')
  })
}

function writeTorrent (file, name, files) {
  const info = { name: Buffer.from(name), 'piece length': 16384, pieces: Buffer.alloc(20) }
  info.files = files.map(([p, length]) => ({ length, path: p.map(x => Buffer.from(x)) }))
  fs.writeFileSync(path.join(tmp, file), toTorrentFile({ info }))
  return path.join(tmp, file)
}

test('refuses names that turn into a folder or lead outside when saved', { skip: process.platform === 'win32' && 'replaced there' }, async t => {
  const engine = setup(t).make()
  for (const bad of ['?', '.?.', '.?']) {
    const p = writeTorrent('odd.torrent', 'x', [[['ok'], 5], [[bad], 0]])
    await assert.rejects(engine.add(p, { all: true }), /Refused/, bad)
  }
  assert.equal(engine.entries.length, 0)
})

test('reports a problem creating an empty file instead of crashing', async t => {
  const { make, out } = setup(t)
  const engine = make()
  const e = await engine.add(writeTorrent('empty.torrent', 'x', [[['real'], 5], [['empty'], 0]]))
  fs.mkdirSync(path.join(out, 'x', 'empty'), { recursive: true }) // a folder is in the way
  fs.writeFileSync(engine.file(e, 'bits'), Buffer.from([0]))
  await engine.choose(e, e.files.map(f => f.path.endsWith('empty')))
  await until(engine, () => e.status === 'error')
})

test('keeps working when its UDP port is taken', async t => {
  const socket = dgram.createSocket('udp4').bind(0, '0.0.0.0')
  await once(socket, 'listening')
  t.after(() => socket.close())
  const { make, out } = setup(t, { client: { ...offline, utp: true, torrentPort: socket.address().port } })
  const engine = make()
  let fatal = null
  engine.on('fatal', err => { fatal = err })
  const e = await engine.add(magnet, { all: true })
  await until(engine, () => fatal || e.status === 'done')
  assert.equal(fatal, null)
  same(out, 'a.bin')
})

test('a problem that stops WebTorrent is still reported', async t => {
  const engine = setup(t, { client: { ...offline, torrentPort: seeder.torrentPort } }).make()
  const [err] = await once(engine, 'fatal')
  assert.equal(err.code, 'EADDRINUSE')
})

test('saves nothing more once it is closed', async t => {
  const engine = setup(t).make()
  const mark = engine.markDownloaded
  // Marking files can take a while, so the app may close before it is done.
  engine.markDownloaded = async function (entry) {
    await mark.call(this, entry)
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  const late = once(engine, 'finished')
  const e = await engine.add(magnet, { all: true })
  await until(engine, () => e.status === 'done')
  await engine.close()
  const state = path.join(engine.home, 'state.json')
  assert.equal(JSON.parse(fs.readFileSync(state, 'utf8')).entries[0].status, 'done')
  fs.rmSync(engine.home, { recursive: true })
  await late
  assert.ok(!fs.existsSync(state))
})

test('explains bad input', async t => {
  const engine = setup(t).make()
  await assert.rejects(engine.add('magnet:?xt=nope'), /not valid/)
  await assert.rejects(engine.add('/no/such.torrent'), /not found/)
  const p = path.join(tmp, 'junk.torrent')
  fs.writeFileSync(p, 'junk')
  await assert.rejects(engine.add(p), /not a valid/)
  assert.equal(normalizeInput("'/tmp/a b.torrent' "), '/tmp/a b.torrent')
  if (process.platform === 'win32') assert.equal(normalizeInput('"C:\\a b\\c.torrent"'), 'C:\\a b\\c.torrent')
  else assert.equal(normalizeInput('/tmp/a\\ b\\(1\\).torrent'), '/tmp/a b(1).torrent')
})

test('reads the files again after the app did not close properly', async t => {
  const { make, out } = setup(t)
  const first = make()
  const e = await first.add(magnet, { all: true, share: true })
  await until(first, () => e.status === 'seeding')
  await first.close()
  // The saved progress still says complete, but part of a file never reached the disk.
  const a = path.join(out, 'demo', 'a.bin')
  const damaged = Buffer.from(data['a.bin'])
  damaged.fill(0, 1_000_000, 1_100_000)
  fs.writeFileSync(a, damaged)

  const second = make({ unclean: true })
  const r = second.entries[0]
  assert.equal(r.recheck, true)
  r.peers = [peer]
  second.start()
  await until(second, () => r.status === 'downloading')
  await until(second, () => r.status === 'seeding')
  assert.equal(r.recheck, false)
  assert.equal(r.dir, out, 'its own files are not mistaken for somebody else\'s')
  same(out, 'a.bin')
})

test('a saved list of the wrong shape is set aside, and odd entries are skipped', async t => {
  const { make } = setup(t)
  const home = path.join(path.dirname(make().dir), 'home')
  const state = path.join(home, 'state.json')
  for (const text of ['{}', 'null', '{"entries":5}']) {
    fs.rmSync(home, { recursive: true, force: true })
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(state, text)
    assert.equal(make().entries.length, 0)
    assert.ok(fs.readdirSync(home).some(f => f.startsWith('state.broken-')), text)
  }
  fs.writeFileSync(state, JSON.stringify({ entries: [null, { hash: 5 }, { hash: 'ab'.repeat(20), name: 'kept', magnet: 'magnet:?xt=urn:btih:' + 'ab'.repeat(20), status: 'paused' }] }))
  assert.deepEqual(make().entries.map(e => e.name), ['kept'])
})

test('a pause while the details arrive is kept', async t => {
  const { make } = setup(t)
  const engine = make()
  const e = await engine.add(magnet, { all: true })
  await once(e.torrent, 'metadata')
  assert.equal(e.arriving, true)
  await engine.pause(e)
  await until(engine, () => !e.arriving)
  assert.equal(e.status, 'paused')
  assert.equal(e.files.length, 3, 'the details are kept')
  e.peers = [peer]
  engine.resume(e)
  await until(engine, () => e.status === 'done')
})

test('adds to another folder when asked', async t => {
  const { make, out } = setup(t)
  const engine = make()
  const e = await engine.add(magnet, { all: true, dir: path.join(out, 'elsewhere') })
  await until(engine, () => e.status === 'done')
  same(path.join(out, 'elsewhere'), 'c.txt')
})

test('one bad line does not hold back the others, from the box or another command', async t => {
  const { make, out } = setup(t)
  const engine = make()
  const inbox = path.join(out, 'inbox')
  fs.mkdirSync(inbox, { recursive: true })
  const app = new App(engine, { settingsFile: path.join(out, 'settings.json'), inbox })
  const first = await engine.add(torrentPath)
  const other = path.join(tmp, 'other.torrent')
  fs.writeFileSync(other, toTorrentFile({ ...seed, info: { ...seed.info, name: Buffer.from('other') }, files: undefined }))

  const err = await app.addAll(`${torrentPath}\n${path.join(tmp, 'missing.torrent')}\n${other}`).catch(e => e)
  assert.match(err.message, /^2 of 3 not added\. Already in your list/)
  assert.deepEqual(err.failed, [torrentPath, path.join(tmp, 'missing.torrent')])
  assert.deepEqual(engine.entries.map(e => e.name), ['demo', 'other'])
  await assert.rejects(app.addAll('nothing here'), { message: 'File not found: nothing here' })

  // What "torrent -y -o there --share <files>" leaves for the running copy.
  await engine.remove(engine.entries[1])
  fs.writeFileSync(path.join(inbox, '1.txt'), JSON.stringify({ items: [torrentPath, other], all: true, dir: path.join(out, 'there'), share: true }))
  app.readInbox()
  await until(engine, () => engine.entries.length === 2)
  const added = engine.entries[1]
  assert.deepEqual([added.dir, added.share, added.confirmed], [path.join(out, 'there'), true, true])
  assert.match(app.ui.toast.text, /^1 of 2 not added/)
  assert.equal(first.share, false)
  await engine.pause(added)
})

// Stands in for a full disk: nothing can be written any more.
function fillDisk (t) {
  return t.mock.method(fs, 'writeFileSync', () => {
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  })
}

test('a full disk stops the download with an explanation, and the app goes on', async t => {
  const { make } = setup(t)
  const engine = make()
  const warnings = []
  engine.on('warning', text => warnings.push(text))
  const e = await engine.add(torrentPath)
  const disk = fillDisk(t)
  engine.fail(e, Object.assign(new Error('write'), { code: 'ENOSPC' }))
  assert.equal(e.error, 'The disk is full')
  engine.save()
  assert.deepEqual(warnings, ['Could not save your list: the disk is full'], 'said once, not every time')
  disk.mock.restore()
  engine.save()
  assert.equal(engine.unsaved, false)
  const [saved] = JSON.parse(fs.readFileSync(path.join(engine.home, 'state.json'), 'utf8')).entries
  assert.equal(saved.status, 'error')
})

test('progress that could not be saved is saved later', async t => {
  const { make } = setup(t, { down: 500_000 })
  const engine = make()
  const e = await engine.add(torrentPath)
  e.peers = [peer]
  await engine.choose(e, e.files.map(() => true))
  await until(engine, () => e.torrent?.ready && e.dirty)
  const disk = fillDisk(t)
  engine.saveProgress(e)
  assert.ok(e.dirty)
  disk.mock.restore()
  engine.saveProgress(e)
  assert.ok(!e.dirty)
})

test('warns when everything is downloaded without asking and does not fit', async t => {
  const { make } = setup(t)
  const engine = make()
  t.mock.method(fs.promises, 'statfs', async () => ({ bavail: 1000, bsize: 1000 }))
  const warned = once(engine, 'warning', { signal: AbortSignal.timeout(5000) })
  await engine.add(torrentPath, { all: true })
  assert.match((await warned)[0], /Not enough space for demo: needs 5\.00 MB, 1\.00 MB free/)
})

test('the file list learns how much space is free', async t => {
  const { make } = setup(t)
  const engine = make()
  t.mock.method(fs.promises, 'statfs', async () => ({ bavail: 1000, bsize: 1000 }))
  const app = new App(engine, { settingsFile: path.join(engine.home, 'settings.json'), inbox: engine.home })
  const e = await engine.add(torrentPath)
  app.openFiles(e)
  await until(engine, () => app.ui.modal.free === 1_000_000)
})

test('long help scrolls, and other keys close it', t => {
  const { make } = setup(t)
  const engine = make()
  const app = new App(engine, { settingsFile: path.join(engine.home, 'settings.json'), inbox: engine.home })
  app.onKey('?', {})
  app.onKey(undefined, { name: 'down' })
  assert.deepEqual([app.ui.modal.type, app.ui.modal.top], ['help', 1])
  app.onKey('x', { name: 'x' })
  assert.equal(app.ui.modal, null)
})

// Starts a download of the demo torrent from one peer that will not help.
async function stalled (t, address) {
  const { make } = setup(t)
  const engine = make()
  const e = await engine.add(torrentPath)
  e.peers = [address]
  await engine.choose(e, e.files.map(() => true))
  e.startedAt = Date.now() - 120_000
  return { engine, e }
}
async function helper (t, start) {
  const client = new WebTorrent(offline)
  t.after(() => new Promise(resolve => client.destroy(resolve)))
  await new Promise(resolve => start(client, resolve))
  return `127.0.0.1:${client.torrentPort}`
}

test('sees that everybody makes us wait', async t => {
  const address = await helper(t, (c, ready) => {
    const seeding = c.seed(path.join(tmp, 'src', 'demo'), { announce: [], pieceLength: 32768 }, ready)
    seeding.on('wire', wire => { wire.unchoke = () => {} }) // never lets anybody have a turn
  })
  const { engine, e } = await stalled(t, address)
  await until(engine, () => engine.facts(e).useful === 1)
  const facts = engine.facts(e)
  assert.deepEqual([facts.found, facts.connected, facts.open], [1, 1, 0])
})

test('sees that nobody has the missing parts', async t => {
  const address = await helper(t, (c, ready) => c.add(fs.readFileSync(torrentPath), { path: path.join(tmp, 'nothing'), announce: [] }, ready))
  const { engine, e } = await stalled(t, address)
  await until(engine, () => engine.facts(e).connected === 1)
  assert.equal(engine.facts(e).useful, 0)
})

test('only counts people who have the chosen files', async t => {
  const address = await helper(t, (c, ready) => c.seed(path.join(tmp, 'src', 'demo'), { announce: [], pieceLength: 32768 }, ready))
  const { make } = setup(t)
  const engine = make()
  const e = await engine.add(torrentPath)
  e.peers = [address]
  await engine.choose(e, e.files.map(f => f.path.endsWith('c.txt')))
  await until(engine, () => e.status === 'done')
  assert.equal(engine.facts(e).connected, 0, 'nothing is left over from the run before')
})

test('sees that the people found do not answer', async t => {
  const server = dgram.createSocket('udp4') // only to get a number that no TCP server uses
  await new Promise(resolve => server.bind(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { engine, e } = await stalled(t, `127.0.0.1:${server.address().port}`)
  await until(engine, () => engine.facts(e).found === 1)
  assert.equal(engine.facts(e).connected, 0)
})

test('the card gets its reason every second, and w opens the explanation', async t => {
  const address = await helper(t, (c, ready) => c.add(fs.readFileSync(torrentPath), { path: path.join(tmp, 'nothing2'), announce: [] }, ready))
  const { engine, e } = await stalled(t, address)
  await until(engine, () => /do not|does not/.test(e.why?.title))
  const app = new App(engine, { settingsFile: path.join(engine.home, 'settings.json'), inbox: engine.home })
  app.onKey('w', { name: 'w' })
  assert.equal(app.ui.modal.type, 'why')
  await until(engine, () => app.ui.modal.free > 0)
  app.onKey('x', { name: 'x' })
  assert.equal(app.ui.modal, null)
})

test('looking at the reason does not use up the question about files', async t => {
  const { make } = setup(t)
  const engine = make()
  const app = new App(engine, { settingsFile: path.join(engine.home, 'settings.json'), inbox: engine.home })
  const e = await engine.add(`magnet:?xt=urn:btih:${'c'.repeat(40)}`)
  app.onKey('w', { name: 'w' })
  e.status = 'choosing' // the details arrive while the box is open
  e.files = [{ path: 'a', length: 1, selected: true, padding: false, done: false }]
  app.onKey('x', { name: 'x' })
  assert.equal(app.ui.modal?.type, 'files')
})

test('does not count this computer, which trackers list as well', async t => {
  const { make } = setup(t)
  const engine = make()
  const e = await engine.add(`magnet:?xt=urn:btih:${'d'.repeat(40)}`)
  await until(engine, () => engine.client.torrentPort)
  const port = engine.client.torrentPort
  e.torrent.emit('peer', `203.0.113.5:${port}`)
  e.torrent.emit('peer', '203.0.113.5:999') // still listed from the last time the app ran
  e.torrent.emit('peer', `[2001:db8::1]:${port}`)
  assert.equal(engine.facts(e).found, 0)
  e.torrent.emit('peer', '198.51.100.7:999')
  assert.equal(engine.facts(e).found, 1)
})

test('a download that stands still lets the next one start, and keeps trying', async t => {
  const nobody = await helper(t, (c, ready) => c.add(fs.readFileSync(torrentPath), { path: path.join(tmp, 'nothing3'), announce: [] }, ready))
  const file = path.join(tmp, 'second.bin')
  fs.writeFileSync(file, randomBytes(200_000))
  let second
  const somebody = await helper(t, (c, ready) => c.seed(file, { announce: [] }, s => { second = s.torrentFile; ready() }))
  fs.writeFileSync(path.join(tmp, 'second.torrent'), second)

  const { make } = setup(t, { max: 1, stallAfter: 2 })
  const engine = make()
  const a = await engine.add(torrentPath)
  a.peers = [nobody]
  await engine.choose(a, a.files.map(() => true))
  const b = await engine.add(path.join(tmp, 'second.torrent'))
  b.peers = [somebody]
  await engine.choose(b, [true])
  assert.equal(b.status, 'queued')
  await until(engine, () => b.status === 'done')
  assert.equal(a.status, 'downloading')
  assert.ok(a.torrent, 'still connected')
  assert.equal(engine.facts(a).gaveUpPlace, true)
})

test('a download holds its place while data arrives, and again when it comes back', async t => {
  const { make } = setup(t, { max: 1, stallAfter: 100 })
  const engine = make()
  const e = engine.makeEntry({ hash: 'e'.repeat(40), name: 'e', status: 'downloading' })
  engine.entries.push(e)
  e.idle = 99
  assert.equal(engine.active, 1)
  e.torrent = { downloadSpeed: 0, uploadSpeed: 0, wires: [], announce: [] }
  e.found = new Set()
  engine.tick()
  assert.equal(engine.active, 0)
  e.torrent.downloadSpeed = 1000
  engine.tick()
  assert.equal(engine.active, 1)
  e.torrent = null
})

test('a long list of dead torrents does not all run at once', t => {
  const { make } = setup(t, { max: 3 })
  const engine = make()
  const dead = n => Array.from({ length: n }, (_, i) => Object.assign(engine.makeEntry({ hash: String(i).padStart(40, '0'), name: 'x', status: 'downloading' }), { idle: 9999 }))
  const started = []
  engine.launch = e => { e.status = 'checking'; started.push(e) }
  const next = engine.makeEntry({ hash: 'f'.repeat(40), name: 'next', status: 'queued' })
  engine.entries = [...dead(20), next]
  engine.pump()
  assert.equal(started.length, 0)
  engine.entries = [...dead(19), next]
  engine.pump()
  assert.deepEqual(started, [next])
})
