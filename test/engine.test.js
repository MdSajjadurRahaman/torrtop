import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import dgram from 'node:dgram'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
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
  // Windows reserves some ports for TCP only, so let TCP choose the number.
  const tcp = net.createServer().listen(0, '0.0.0.0')
  await once(tcp, 'listening')
  const { port } = tcp.address()
  const socket = dgram.createSocket('udp4').bind(port, '0.0.0.0')
  await once(socket, 'listening')
  t.after(() => socket.close())
  await new Promise(resolve => tcp.close(resolve))
  const { make, out } = setup(t, { client: { ...offline, utp: true, torrentPort: port } })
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

test('warnings from a torrent are passed on with their entry, not shown', async t => {
  const { make } = setup(t)
  const engine = make()
  const heard = []
  const shown = []
  engine.on('torrentWarning', (entry, err) => heard.push([entry.name, err.message]))
  engine.on('warning', text => shown.push(text))
  const loading = await engine.add(`magnet:?xt=urn:btih:${'d'.repeat(40)}&dn=lost`)
  const loaded = await engine.add(torrentPath, { all: true })
  await until(engine, () => loading.torrent && loaded.torrent)
  loading.torrent.emit('warning', new Error('tracker did not answer'))
  loaded.torrent.emit('warning', new Error('peer went away'))
  assert.deepEqual(heard, [['lost', 'tracker did not answer'], ['demo', 'peer went away']])
  assert.deepEqual(shown, [])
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

test('limits change while a download runs, without losing the connection', async t => {
  const { make, out } = setup(t, { down: 1_000_000 })
  const engine = make()
  const e = await engine.add(torrentPath)
  e.peers = [peer]
  await engine.choose(e, e.files.map(() => true))
  await until(engine, () => e.torrent?.ready && e.torrent.downloaded > 400_000)
  const [wire] = e.torrent.wires
  engine.setLimits({ down: 20_000 }) // far lower: data that already waits must not get stuck
  const before = e.torrent.received
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.equal(e.torrent.wires[0], wire, 'still the same connection')
  assert.ok(e.torrent.received - before < 400_000, `slowed down, got ${e.torrent.received - before}`)
  engine.setLimits({ down: -1 })
  await until(engine, () => e.status === 'done')
  for (const name of Object.keys(data)) same(out, name)
})

function withApp (engine, options) {
  return new App(engine, { settingsFile: path.join(engine.home, 'settings.json'), inbox: engine.home, ...options })
}
const type = (app, text) => { for (const c of text) app.onKey(c, { name: c.toLowerCase() }) }
const press = (app, ...names) => { for (const name of names) app.onKey(undefined, { name }) }

test('l changes the limits, and they are there the next time', async t => {
  const { make } = setup(t)
  const engine = make()
  const app = withApp(engine)
  type(app, 't') // another setting, which must survive
  type(app, 'l')
  assert.equal(app.ui.modal.type, 'limits')
  type(app, '5')
  press(app, 'return')
  assert.match(app.ui.modal.error, /such as 5M or 500k/)
  type(app, 'M')
  press(app, 'down')
  type(app, '500k')
  press(app, 'return')
  assert.equal(app.ui.modal, null)
  assert.deepEqual(engine.limits, { down: 5e6, up: 500e3, slow: false })
  type(app, 't')

  const next = make()
  const again = withApp(next)
  assert.deepEqual(next.limits, { down: 5e6, up: 500e3, slow: false })
  assert.equal(again.ui.theme, app.ui.theme)
})

test('s switches slow mode, and esc changes nothing', t => {
  const { make } = setup(t)
  const engine = make()
  const app = withApp(engine)
  type(app, 'ls')
  press(app, 'escape')
  assert.equal(engine.limits.slow, false)
  type(app, 'ls')
  press(app, 'return')
  assert.equal(engine.limits.slow, true)
  assert.equal(engine.facts(engine.makeEntry({ hash: 'a', name: 'a' })).limit, 500e3)
})

test('limits given when starting win over saved ones', t => {
  const { make } = setup(t)
  const first = make()
  fs.writeFileSync(path.join(first.home, 'settings.json'), JSON.stringify({ down: 1e6, up: 2e6, slow: true }))
  const engine = make({ down: 9e6 })
  withApp(engine, { given: ['down'] })
  assert.deepEqual(engine.limits, { down: 9e6, up: 2e6, slow: false })
})

test('odd saved limits are ignored', t => {
  const { make } = setup(t)
  const engine = make()
  fs.writeFileSync(path.join(engine.home, 'settings.json'), JSON.stringify({ down: 'x', up: 3, slow: 'yes' }))
  withApp(engine)
  assert.deepEqual(engine.limits, { down: -1, up: -1, slow: false })
})

test('saves in the folder chosen together with the files', async t => {
  const { make, out } = setup(t)
  const engine = make()
  const e = await engine.add(torrentPath)
  e.peers = [peer]
  const dir = path.join(out, '..', 'elsewhere')
  await engine.choose(e, e.files.map(() => true), { dir })
  await until(engine, () => e.status === 'done')
  assert.equal(e.dir, path.resolve(dir))
  same(dir, 'a.bin')
  assert.ok(!fs.existsSync(path.join(out, 'demo')))
  await assert.rejects(engine.choose(e, e.files.map(() => true), { dir: out }), /already started/)
  assert.equal(e.status, 'done', 'nothing has changed')
})

test('tab changes the folder, and the next torrent offers it again', async t => {
  const { make, out } = setup(t)
  const engine = make()
  const app = withApp(engine)
  const e = await engine.add(torrentPath)
  app.openFiles(e)
  press(app, 'tab')
  app.onKey(undefined, { name: 'u', ctrl: true })
  type(app, 'jazz ak') // letters that do other things in the list, and a space
  press(app, 'return')
  assert.equal(app.ui.modal.dir, path.join(out, 'jazz ak'), 'a plain name is a folder in the usual place')
  assert.ok(!app.ui.modal.editing)
  press(app, 'return')
  await until(engine, () => e.status !== 'choosing')
  assert.equal(e.dir, path.join(out, 'jazz ak'))

  const next = withApp(make())
  const other = next.engine.makeEntry({ hash: 'a'.repeat(40), name: 'x', status: 'choosing', files: e.files })
  next.openFiles(other)
  press(next, 'tab', 'down')
  assert.equal(next.ui.modal.folder, path.join(out, 'jazz ak'))
  press(next, 'up', 'return')
  assert.equal(next.ui.modal.dir, out)
})

test('a folder that cannot be used is refused, and esc keeps the old one', async t => {
  const { make, out } = setup(t)
  const engine = make()
  const app = withApp(engine)
  app.openFiles(await engine.add(torrentPath))
  press(app, 'tab')
  app.onKey(undefined, { name: 'u', ctrl: true })
  app.onPaste(`'${torrentPath}'`) // dropped onto the window, with quotes
  press(app, 'return')
  assert.match(app.ui.modal.error, /is a file, not a folder/)
  assert.ok(app.ui.modal.editing)
  press(app, 'escape')
  assert.equal(app.ui.modal.type, 'files')
  assert.deepEqual([app.ui.modal.dir, app.ui.modal.editing, app.ui.modal.error], [out, false, null])
})

test('the free space is that of the chosen folder', async t => {
  const { make, out } = setup(t)
  const engine = make()
  t.mock.method(fs.promises, 'statfs', async dir => ({ bavail: dir.includes('big') ? 9e6 : 1, bsize: 1000 }))
  const app = withApp(engine)
  app.openFiles(await engine.add(torrentPath))
  await until(engine, () => app.ui.modal.free === 1000)
  press(app, 'tab')
  type(app, '-big')
  press(app, 'return')
  assert.equal(app.ui.modal.dir, `${out}-big`)
  await until(engine, () => app.ui.modal.free === 9e9)
})

test('the folder stays when a download has started', async t => {
  const { make, out } = setup(t)
  const engine = make()
  const app = withApp(engine)
  const e = await engine.add(torrentPath, { all: true })
  await until(engine, () => e.status === 'downloading')
  app.openFiles(e)
  press(app, 'tab')
  assert.ok(!app.ui.modal.editing)
  assert.match(app.ui.modal.error, /already started/)
  assert.equal(app.ui.modal.dir, out)
})

test('a dropped folder replaces the one in the box, other text is added', async t => {
  const { make, out } = setup(t)
  const app = withApp(make())
  app.openFiles(await app.engine.add(torrentPath))
  press(app, 'tab')
  app.onPaste('-more')
  assert.equal(app.ui.modal.folder, `${out}-more`)
  app.onPaste(`'${tmp}'\n`)
  assert.equal(app.ui.modal.folder, tmp)
})

// A finished demo download in an engine where undo is possible for a while.
async function finished (t, opts = {}) {
  const { make, out } = setup(t, opts)
  const engine = make()
  const e = await engine.add(magnet, { all: true })
  await until(engine, () => e.status === 'done')
  return { make, out, engine, e }
}
const savedHashes = engine => JSON.parse(fs.readFileSync(path.join(engine.home, 'state.json'), 'utf8')).entries.map(e => e.hash)

test('undo brings back a removed torrent with its files, in its place', async t => {
  const { engine, e, out } = await finished(t)
  engine.entries.push(engine.makeEntry({ hash: 'b'.repeat(40), name: 'b', status: 'paused' }))
  await engine.removeLater(e, { deleteFiles: true })
  assert.equal(engine.entries.length, 1)
  same(out, 'a.bin')
  assert.equal(await engine.undo(), e)
  assert.equal(engine.entries[0], e)
  assert.equal(e.status, 'done')
  assert.equal(await engine.undo(), null, 'only once')
  await engine.close()
  same(out, 'a.bin')
})

test('the files go when the time for undo is over', async t => {
  const { engine, e, out } = await finished(t, { undoFor: 0.3 })
  await engine.removeLater(e, { deleteFiles: true })
  assert.deepEqual(savedHashes(engine), [e.hash], 'a crash now brings it back instead of losing track of it')
  await until(engine, () => !fs.existsSync(path.join(out, 'demo')))
  await until(engine, () => !savedHashes(engine).length)
  assert.ok(!fs.existsSync(engine.file(e, 'torrent')))
  assert.equal(await engine.undo(), null)
})

test('quitting finishes what was removed', async t => {
  const { make, engine, e, out } = await finished(t)
  await engine.removeLater(e, { deleteFiles: true })
  await engine.close()
  assert.ok(!fs.existsSync(path.join(out, 'demo')))
  assert.equal(make().entries.length, 0)
})

test('adding a removed torrent again is safe from the late delete', async t => {
  const { engine, e, out } = await finished(t, { undoFor: 1 })
  await engine.removeLater(e, { deleteFiles: true })
  const again = await engine.add(magnet, { all: true })
  await until(engine, () => again.status === 'done')
  await new Promise(resolve => setTimeout(resolve, 1200))
  for (const name of Object.keys(data)) same(out, name)
  assert.deepEqual(engine.entries, [again])
})

test('undo goes on with a download that was running', async t => {
  const { make, out } = setup(t, { down: 1_500_000 })
  const engine = make()
  const e = await engine.add(torrentPath)
  e.peers = [peer]
  await engine.choose(e, e.files.map(() => true))
  await until(engine, () => e.torrent?.ready && e.torrent.downloaded > 700_000)
  engine.setLimits({ down: -1 })
  e.peers = [peer]
  engine.removeLater(e) // and undo at once, while it is still stopping
  await engine.undo()
  await until(engine, () => e.status === 'done')
  for (const name of Object.keys(data)) same(out, name)
})

test('files that another torrent in the list uses stay', async t => {
  const { engine, e, out } = await finished(t)
  const twin = engine.makeEntry({ ...e, hash: 'c'.repeat(40), status: 'done', files: e.files.filter(f => f.path.endsWith('a.bin')) })
  engine.entries.push(twin)
  await engine.remove(e, { deleteFiles: true })
  same(out, 'a.bin')
  assert.ok(!fs.existsSync(path.join(out, 'demo', 'c.txt')))
})

test('a file that cannot be deleted later is a message, not a crash', async t => {
  const { engine, e } = await finished(t, { undoFor: 0.1 })
  t.mock.method(engine, 'deleteFiles', () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) })
  const warned = once(engine, 'warning', { signal: AbortSignal.timeout(5000) })
  await engine.removeLater(e, { deleteFiles: true })
  assert.match((await warned)[0], /Could not delete .*demo/)
})

test('u undoes a removal, also when the list is empty', async t => {
  const { engine, e } = await finished(t)
  const app = withApp(engine)
  type(app, 'r')
  press(app, 'down', 'return')
  assert.equal(engine.entries.length, 0)
  assert.match(app.ui.toast.text, /press u to undo/i)
  assert.ok(app.ui.toast.until >= app.ui.time + 9.9, 'shown as long as it is possible')
  type(app, 'u')
  await until(engine, () => engine.entries.length === 1 && /Back in the list/.test(app.ui.toast.text))
  assert.equal(app.current, e)
  type(app, 'u')
  await until(engine, () => /Nothing to undo/.test(app.ui.toast.text))
})

test('a finished download stays on screen until a key is pressed', t => {
  const { make } = setup(t)
  const app = withApp(make())
  const write = t.mock.method(process.stdout, 'write', () => true)
  app.finished({ name: 'one' })
  app.finished({ name: 'two' })
  write.mock.restore()
  assert.match(write.mock.calls[0].arguments[0], /^\x07/)
  assert.match(app.ui.toast.text, /2 finished, the last one: two/)
  assert.equal(app.ui.toast.until, Infinity)
  assert.equal(app.unseen, 2)
  press(app, 'up')
  assert.equal(app.unseen, 0)
  assert.ok(app.ui.toast.until <= app.ui.time + 5, 'then it goes away as usual')
})

test('quitting asks first only when something stops', t => {
  const { make } = setup(t)
  const engine = make()
  const app = withApp(engine)
  let quits = 0
  app.stop = () => {}
  app.onQuit = () => { quits++ }
  const entry = status => engine.makeEntry({ hash: status, name: status, status })
  for (const status of ['metadata', 'queued', 'checking', 'downloading', 'seeding']) {
    engine.entries = [entry(status)]
    type(app, 'q')
    assert.equal(app.ui.modal?.type, 'quit', status)
    press(app, 'escape')
    assert.equal(app.ui.modal, null)
  }
  assert.equal(quits, 0)
  type(app, 'qq')
  assert.equal(quits, 1)
  app.quitting = false
  app.ui.modal = null
  engine.entries = ['paused', 'done', 'error', 'choosing'].map(entry)
  type(app, 'q')
  assert.equal(quits, 2)
  app.quitting = false
  engine.entries = [entry('downloading')]
  app.onKey(undefined, { name: 'c', ctrl: true })
  assert.equal(quits, 3, 'ctrl+c quits at once')
})

test('esc and q pressed quickly, which arrive as one key, do not quit', t => {
  const { make } = setup(t)
  const engine = make()
  const app = withApp(engine)
  let quits = 0
  app.stop = () => {}
  app.onQuit = () => { quits++ }
  engine.entries = [engine.makeEntry({ hash: 'a', name: 'a', status: 'downloading' })]
  for (const name of ['q', 'return']) {
    type(app, 'q')
    assert.equal(app.ui.modal.type, 'quit')
    app.onKey(undefined, { name, meta: true })
    assert.equal(app.ui.modal, null)
  }
  assert.equal(quits, 0)
})

// ---- playing ----

const fetchAll = async (url, range) => {
  const res = await fetch(url, { headers: range ? { range } : {}, signal: AbortSignal.timeout(15_000) })
  return { res, body: Buffer.from(await res.arrayBuffer()) }
}
const indexOf = (e, name) => e.files.findIndex(f => f.path.replaceAll('\\', '/').endsWith(name))
async function downloading (t, opts) {
  const { make, out } = setup(t, opts)
  const engine = make()
  const e = await engine.add(torrentPath)
  e.peers = [peer]
  await engine.choose(e, e.files.map(() => true))
  return { make, engine, e, out, a: indexOf(e, 'a.bin'), b: indexOf(e, 'b.bin') }
}

test('a file can be played while it downloads', async t => {
  const { engine, e, b } = await downloading(t, { down: 2_000_000 })
  const { url } = await engine.play(e, b)
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{20,}\/b\.bin$/)
  const res = await fetch(url)
  assert.notEqual(e.status, 'done')
  assert.equal(res.headers.get('accept-ranges'), 'bytes')
  assert.equal(res.headers.get('access-control-allow-origin'), null, 'websites may not read it')
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(data['sub/b.bin']))
})

test('jumping ahead brings those parts first', async t => {
  const { engine, e, a } = await downloading(t, { down: 500_000 })
  const { url } = await engine.play(e, a)
  const { res, body } = await fetchAll(url, 'bytes=2900000-')
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-range'), 'bytes 2900000-2999999/3000000')
  assert.ok(body.equals(data['a.bin'].subarray(2_900_000)))
  engine.sample(e)
  assert.ok(e.got < e.size / 2, `${e.got} of ${e.size} was needed`)
})

test('answers the ranges that players ask for, and nothing else', async t => {
  const { engine, e, a } = await downloading(t, { down: 1_500_000 })
  const { url } = await engine.play(e, a)
  assert.ok((await fetchAll(url, 'bytes=100-199')).body.equals(data['a.bin'].subarray(100, 200)))
  assert.ok((await fetchAll(url, 'bytes=-50')).body.equals(data['a.bin'].subarray(-50)))
  assert.equal((await fetchAll(url, 'bytes=3000000-')).res.status, 416)
  const several = await fetch(url, { headers: { range: 'bytes=1-2,5-6' } })
  assert.equal(several.status, 200)
  await several.body.cancel()
  const head = await fetch(url, { method: 'HEAD' })
  assert.equal(head.headers.get('content-length'), '3000000')
  assert.equal((await fetch(url, { method: 'POST' })).status, 405)
  assert.equal((await fetch(url.replace(/\/[\w-]{20,}\//, '/guess/'))).status, 404)
  assert.equal((await engine.play(e, a)).url, url, 'the address stays the same')
})

test('playing goes on when the download finishes', async t => {
  const { engine, e, a } = await downloading(t, { down: 3_000_000 })
  // Sends the first part, and the rest once the download is done. A slow reader
  // is not enough: the system's network buffers can hold the whole file.
  const { media } = engine
  const read = media.read
  let goOn
  const finished = new Promise(resolve => { goOn = resolve })
  media.read = async function * (...args) {
    for await (const part of read.apply(media, args)) {
      yield part
      await finished
    }
  }
  const res = await fetch((await engine.play(e, a)).url)
  const reader = res.body.getReader()
  const chunks = [(await reader.read()).value]
  await until(engine, () => e.status === 'done' && !e.torrent)
  assert.equal(engine.watching, 1)
  goOn()
  for (let r; !(r = await reader.read()).done;) chunks.push(r.value)
  assert.ok(Buffer.concat(chunks).equals(data['a.bin']))
  await until(engine, () => engine.watching === 0)
  assert.deepEqual(await engine.play(e, a), { file: engine.diskPaths(e)[a] }, 'a finished file needs no server')
})

test('playing starts a paused or waiting download, but not a skipped file', async t => {
  const { make } = setup(t, { max: 1 })
  const engine = make()
  engine.entries.push(engine.makeEntry({ hash: 'd'.repeat(40), name: 'busy', status: 'downloading' }))
  const e = await engine.add(torrentPath)
  await assert.rejects(engine.play(e, 0), /Choose/)
  const a = indexOf(e, 'a.bin')
  const b = indexOf(e, 'b.bin')
  await engine.choose(e, e.files.map((_, i) => i === a))
  assert.equal(e.status, 'queued')
  await assert.rejects(engine.play(e, b), /not chosen/)
  await engine.play(e, a)
  assert.notEqual(e.status, 'queued')
  await until(engine, () => e.status === 'downloading')
  await engine.pause(e)
  await engine.play(e, a)
  assert.notEqual(e.status, 'paused')
})

test('removing a torrent or quitting ends what is playing', async t => {
  for (const end of [(engine, e) => engine.removeLater(e), engine => engine.close()]) {
    const { make } = setup(t)
    const engine = make()
    const e = await engine.add(torrentPath, { all: true }) // nobody has it, so it waits forever
    const res = await fetch((await engine.play(e, indexOf(e, 'a.bin'))).url)
    const ended = assert.rejects(res.arrayBuffer())
    await end(engine, e)
    await ended
    await until(engine, () => engine.watching === 0)
  }
})

function watcher (t, files, options) {
  const { make } = setup(t)
  const engine = make()
  const e = engine.makeEntry({ hash: 'e'.repeat(40), name: 'x', status: 'downloading', files: files.map(f => ({ path: f, length: 5, selected: true })) })
  engine.entries.push(e)
  const opened = []
  const app = withApp(engine, { open: (...args) => opened.push(args), playerFor: url => ({ name: 'VLC', command: ['vlc', [url]] }), ...options })
  const play = t.mock.method(engine, 'play', async (_, i) => ({ url: `http://x/${i}` }))
  return { engine, app, e, opened, play }
}

test('v plays the only video at once', async t => {
  const { engine, app, opened } = watcher(t, ['x/readme.txt', 'x/film.mkv'])
  type(app, 'v')
  await until(engine, () => opened.length)
  assert.deepEqual(opened[0].slice(0, 2), ['vlc', ['http://x/1']])
  assert.match(app.ui.toast.text, /VLC.*film\.mkv/)
})

test('v asks which one when there are several', async t => {
  const { engine, app, opened } = watcher(t, ['x/1.mp3', 'x/cover.jpg', 'x/2.mp3'])
  type(app, 'v')
  assert.equal(app.ui.modal.type, 'play')
  assert.deepEqual(app.ui.modal.rows.map(r => r.i), [0, 2])
  press(app, 'down', 'return')
  assert.equal(app.ui.modal, null)
  await until(engine, () => opened.length)
  assert.deepEqual(opened[0][1], ['http://x/2'])
})

test('v says why it cannot play', async t => {
  const none = watcher(t, ['x/readme.txt'])
  type(none.app, 'v')
  assert.match(none.app.ui.toast.text, /No video or audio/)
  const bare = watcher(t, ['film.mkv'], { playerFor: () => null })
  type(bare.app, 'v')
  await until(bare.engine, () => /Install mpv or VLC/.test(bare.app.ui.toast?.text))
  assert.equal(bare.opened.length, 0)
})

test('v opens a finished file in the usual program', async t => {
  const { engine, app, opened, play } = watcher(t, ['film.mkv'])
  play.mock.mockImplementation(async () => ({ file: '/d/film.mkv' }))
  type(app, 'v')
  await until(engine, () => opened.length)
  assert.ok(opened[0][1].includes('/d/film.mkv'))
})

test('quitting asks first while something plays', t => {
  const { engine, app, e } = watcher(t, ['film.mkv'])
  e.status = 'done'
  engine.media.open = 1
  type(app, 'q')
  assert.equal(app.ui.modal?.type, 'quit')
  assert.equal(app.ui.modal.watching, true)
})

test('b in the quit box goes on in the background', t => {
  const { make } = setup(t)
  const engine = make()
  const app = withApp(engine)
  const quits = []
  app.stop = () => {}
  app.onQuit = options => { quits.push(options) }
  engine.entries = [engine.makeEntry({ hash: 'a', name: 'a', status: 'downloading' })]
  type(app, 'q')
  app.onKey(undefined, { name: 'b', meta: true })
  assert.equal(quits.length, 0)
  type(app, 'qb')
  assert.deepEqual(quits, [{ background: true }])
})

test('after a restart or a pause it goes back to the people it knew', async t => {
  const { make, engine, e, out } = await downloading(t, { down: 1_000_000 })
  await until(engine, () => e.torrent?.ready && e.torrent.downloaded > 300_000)
  await engine.pause(e)
  engine.resume(e)
  await until(engine, () => e.torrent?.wires.length)
  await engine.close()
  const next = make({ down: -1 })
  next.start()
  await until(next, () => next.entries[0].status === 'done', 8000)
  await until(next, () => !next.entries[0].known.length)
  for (const name of Object.keys(data)) same(out, name)
})

test('a file address that cannot be read is a message in the folder box, not a crash', async t => {
  const { make } = setup(t)
  const engine = make()
  const app = withApp(engine)
  app.openFiles(await engine.add(torrentPath))
  press(app, 'tab')
  for (const bad of ['file:///a%zz', ...(process.platform === 'win32' ? [] : ['file://server/share/x'])]) {
    app.ui.modal.folder = ''
    app.onPaste(bad)
    assert.match(app.ui.modal.error, /file address/)
    app.ui.modal.folder = bad
    press(app, 'return')
    assert.match(app.ui.modal.error, /file address/)
    assert.ok(app.ui.modal.editing)
  }
})

test('limits for one run are not saved with the colours', t => {
  const { make } = setup(t)
  const engine = make({ down: 500_000 })
  const file = path.join(engine.home, 'settings.json')
  const saved = { down: 2_000_000, up: -1, slow: true }
  fs.writeFileSync(file, JSON.stringify(saved))
  const app = withApp(engine, { given: ['down'] })
  type(app, 't')
  const { down, up, slow } = JSON.parse(fs.readFileSync(file))
  assert.deepEqual({ down, up, slow }, saved)
  assert.equal(engine.limits.down, 500_000)
  type(app, 'l')
  press(app, 'return')
  assert.equal(JSON.parse(fs.readFileSync(file)).down, 500_000, 'saving the box does keep them')
})

test('limits taken over from the background win over saved ones, and are not saved', t => {
  const { make } = setup(t)
  const engine = make()
  const file = path.join(engine.home, 'settings.json')
  fs.writeFileSync(file, JSON.stringify({ down: 2_000_000, up: -1, slow: true }))
  const app = withApp(engine, { limits: { down: 500_000, up: -1, slow: false } })
  assert.deepEqual(engine.limits, { down: 500_000, up: -1, slow: false })
  type(app, 't')
  assert.equal(JSON.parse(fs.readFileSync(file)).down, 2_000_000)
})

// ---- filter ----

function filled (t, ...names) {
  const engine = setup(t).make()
  engine.entries = names.map((name, i) => engine.makeEntry({ hash: String(i), name, status: 'paused' }))
  return { engine, app: withApp(engine) }
}

test('/ filters the list, and keys act on what is shown', t => {
  const { app } = filled(t, 'red car', 'one fish', 'two fish')
  app.onKey('/', { name: '/' })
  type(app, 'fish')
  assert.equal(app.ui.filter, 'fish')
  assert.equal(app.current.name, 'one fish')
  press(app, 'down')
  assert.equal(app.current.name, 'two fish')
  press(app, 'return')
  type(app, 'r')
  assert.equal(app.ui.modal.entry.name, 'two fish')
  press(app, 'escape', 'escape')
  assert.equal(app.ui.filter, '')
  assert.equal(app.current.name, 'two fish', 'the same one stays selected')
})

test('while typing a filter, letters are not keys', t => {
  const { app } = filled(t, 'quartz', 'other')
  app.onKey('/', { name: '/' })
  type(app, 'qr?')
  assert.equal(app.ui.modal, null)
  press(app, 'backspace', 'backspace')
  assert.equal(app.ui.filter, 'q')
  app.onPaste('uar\n')
  assert.equal(app.ui.filter, 'quar')
  app.onKey(undefined, { name: 'u', ctrl: true })
  assert.equal(app.ui.filter, '')
  press(app, 'return')
  assert.equal(app.ui.typing, false)
  app.onKey('/', { name: '/' })
  type(app, 'zebra')
  assert.equal(app.current, undefined)
  press(app, 'return')
  type(app, 'r') // nothing is shown, so there is nothing to remove
  assert.equal(app.ui.modal, null)
  press(app, 'escape')
  assert.equal(app.ui.filter, '', 'esc also works when nothing matches')
})

test('a torrent that is added or brought back is never hidden by the filter', async t => {
  const { engine, app } = filled(t, 'red car', 'one fish')
  app.onKey('/', { name: '/' })
  type(app, 'car')
  app.onPaste(magnet) // a link is added, also while typing a filter
  await until(engine, () => engine.entries.length === 3)
  assert.equal(app.ui.filter, '')
  assert.equal(app.ui.typing, false)
  assert.equal(app.current.name, 'demo')
  app.ui.index = 1
  app.removeEntry(app.current, false)
  app.onKey('/', { name: '/' })
  type(app, 'car')
  await app.undo()
  assert.equal(app.current.name, 'one fish')
})

const savedEntries = engine => JSON.parse(fs.readFileSync(path.join(engine.home, 'state.json'), 'utf8')).entries

test('sharing stops once it has uploaded as much as it downloaded', async t => {
  const { make } = setup(t)
  const engine = make()
  const e = await engine.add(magnet, { all: true, share: true, goal: { ratio: 1 } })
  await until(engine, () => e.status === 'seeding')
  const stopped = once(engine, 'shared')
  // Somebody else downloads everything from this app alone.
  const other = new WebTorrent(offline)
  t.after(() => new Promise(resolve => other.destroy(resolve)))
  const copy = other.add(seed.torrentFile, { path: path.join(tmp, `other${n++}`) })
  copy.once('ready', () => copy.addPeer(`127.0.0.1:${engine.client.torrentPort}`))
  await until(engine, () => e.status === 'done', 30_000)
  assert.deepEqual(await stopped, [e])
  assert.ok(e.uploaded >= e.size, `uploaded ${e.uploaded} of ${e.size}`)
  assert.deepEqual([e.share, e.torrent], [false, null])
  const [saved] = savedEntries(engine)
  assert.deepEqual([saved.status, saved.share, saved.goal], ['done', false, { ratio: 1 }])
})

test('sharing stops after the hours it was given, counting only time spent sharing', async t => {
  const { make } = setup(t)
  const engine = make({ goal: { hours: 2 / 3600 } }) // as from --share-until
  const e = await engine.add(magnet, { all: true, share: true })
  assert.deepEqual(e.goal, { hours: 2 / 3600 })
  await until(engine, () => e.status === 'seeding')
  assert.ok(e.seeded <= 1, `${e.seeded} seconds before it began`)
  await until(engine, () => e.status === 'done')
  assert.ok(e.seeded >= 2)
  assert.deepEqual([e.share, e.torrent], [false, null])
})

test('what it uploaded while downloading counts, so a met goal means no sharing', async t => {
  const { make } = setup(t)
  const engine = make()
  const e = await engine.add(torrentPath, { share: true, goal: { ratio: 1 } })
  e.uploaded = 10_000_000 // more than it downloads
  e.peers = [peer]
  await engine.choose(e, e.files.map(() => true))
  await until(engine, () => e.status === 'done')
  assert.deepEqual([e.share, e.torrent], [false, null])
})

test('a goal that is met already keeps sharing off, and --share alone has no goal', async t => {
  const { make } = setup(t)
  const engine = make({ goal: { ratio: 1 } })
  const e = await engine.add(magnet, { all: true, share: true, goal: null })
  assert.equal(e.goal, null)
  await until(engine, () => e.status === 'seeding')
  e.seeded = 3600
  assert.equal(await engine.setShare(e, { share: true, goal: { hours: 1 } }), true)
  assert.deepEqual([e.status, e.share, e.torrent], ['done', false, null])
  assert.equal(await engine.setShare(e, { share: true, goal: { hours: 2 } }), false)
  assert.equal(e.status, 'seeding')
  await engine.setShare(e, { share: false })
  assert.deepEqual([e.status, e.share, e.torrent, e.goal], ['done', false, null, { hours: 2 }])
  assert.equal(await engine.toggleShare(e), false)
  assert.deepEqual([e.status, e.goal], ['seeding', { hours: 2 }])
})

test('a list saved before goals existed loads, and keeps sharing as it did', async t => {
  const { make } = setup(t)
  const first = make()
  await first.close()
  const hash = 'cd'.repeat(20)
  // Exactly what the version before goals saved.
  const old = {
    hash, magnet: `magnet:?xt=urn:btih:${hash}`, name: 'older', dir: first.dir, files: [], status: 'paused',
    autoAll: true, confirmed: true, share: true, uploaded: 7, size: 0, got: 0, addedAt: 1, error: null, recheck: false, known: []
  }
  const odd = { ...old, hash: 'ef'.repeat(20), name: 'odd', goal: { ratio: -1 }, seeded: 'x' }
  fs.writeFileSync(path.join(first.home, 'state.json'), JSON.stringify({ version: 1, entries: [old, odd] }))
  const engine = make({ goal: { ratio: 2 } })
  assert.deepEqual(engine.entries.map(e => [e.name, e.share, e.goal, e.seeded, e.uploaded]),
    [['older', true, null, 0, 7], ['odd', true, null, 0, 7]], 'no goal, so nothing stops early')
  Object.assign(engine.entries[0], { goal: { hours: 3 }, seeded: 60 })
  engine.save()
  await engine.close()
  const [again] = make().entries
  assert.deepEqual([again.goal, again.seeded], [{ hours: 3 }, 60])
})

test('s asks until when to share, and esc changes nothing', async t => {
  const { make } = setup(t)
  const engine = make({ goal: { hours: 12 } })
  const app = withApp(engine)
  const e = engine.makeEntry({ hash: 'ab'.repeat(20), name: 'paused one', status: 'paused', confirmed: true })
  engine.entries.push(e)
  type(app, 's')
  const { type: box, index, ratio, hours } = app.ui.modal
  assert.deepEqual([box, index, ratio, hours], ['share', 0, '1', '12'], 'the goal from the command line is offered')
  press(app, 'down', 'down', 'escape')
  assert.deepEqual([e.share, e.goal, app.ui.modal], [false, null, null])

  type(app, 's')
  press(app, 'down')
  app.onKey(undefined, { name: 'u', ctrl: true })
  press(app, 'return')
  assert.match(app.ui.modal.error, /number above 0/)
  type(app, '2.5')
  press(app, 'return')
  await until(engine, () => app.ui.toast)
  assert.deepEqual([e.share, e.goal, app.ui.modal], [true, { ratio: 2.5 }, null])
  assert.match(app.ui.toast.text, /Will share after it finishes, until it has uploaded 2\.5 times/)

  type(app, 's')
  assert.equal(app.ui.modal.index, 1, 'it opens on what was chosen')
  press(app, 'down', 'down', 'return')
  await until(engine, () => e.goal === null)
  assert.equal(e.share, true)
  type(app, 's')
  assert.equal(app.ui.modal.index, 3)
  press(app, 'up', 'up', 'up', 'return')
  await until(engine, () => !e.share)
  assert.match(app.ui.toast.text, /Stops sharing when it finishes/)
  assert.equal(savedEntries(engine).at(-1).share, false)
})

test('goals handed over by another command are used', async t => {
  const { make, out } = setup(t)
  const engine = make()
  const inbox = path.join(out, 'inbox')
  fs.mkdirSync(inbox, { recursive: true })
  const app = new App(engine, { settingsFile: path.join(out, 'settings.json'), inbox })
  // What "torrtop --share-until 6h <file>" leaves for the running copy.
  fs.writeFileSync(path.join(inbox, '1.txt'), JSON.stringify({ items: [torrentPath], all: false, share: true, goal: { hours: 6 } }))
  app.readInbox()
  await until(engine, () => engine.entries.length === 1)
  assert.deepEqual([engine.entries[0].share, engine.entries[0].goal], [true, { hours: 6 }])
})

// Another torrent with the same files under another name, so it has its own hash.
function renamed (name) {
  const p = path.join(tmp, `${name}.torrent`)
  if (!fs.existsSync(p)) fs.writeFileSync(p, toTorrentFile({ ...seed, info: { ...seed.info, name: Buffer.from(name) }, files: undefined }))
  return p
}
const working = e => ['checking', 'downloading'].includes(e.status)
const order = engine => engine.entries.map(e => e.name)

test('the line can be put in another order, and it stays after a restart', async t => {
  const { make } = setup(t, { max: 1 })
  const engine = make()
  const [a, b, , d] = [
    await engine.add(renamed('q-a'), { all: true }), await engine.add(renamed('q-b'), { all: true }),
    await engine.add(renamed('q-c'), { all: true }), await engine.add(renamed('q-d'), { all: true })
  ]
  assert.ok(working(a))
  assert.ok(engine.move(d, -2))
  assert.ok(engine.move(b, 1))
  assert.equal(engine.move(b, 1), false, 'already last')
  assert.deepEqual(order(engine), ['q-a', 'q-d', 'q-c', 'q-b'])
  await engine.pause(a)
  assert.ok(working(d), 'the first one waiting starts')
  assert.equal(b.status, 'queued')
  await engine.close()

  const next = make()
  assert.deepEqual(order(next), ['q-a', 'q-d', 'q-c', 'q-b'])
  next.start()
  assert.deepEqual(next.entries.map(e => working(e) ? 'working' : e.status), ['paused', 'working', 'queued', 'queued'])
})

test('start now does not wait for a free place, and goes ahead of the line', async t => {
  const { make } = setup(t, { max: 1 })
  const engine = make()
  const [a, b, c] = [
    await engine.add(renamed('s-a'), { all: true }), await engine.add(renamed('s-b'), { all: true }),
    await engine.add(renamed('s-c'), { all: true })
  ]
  assert.deepEqual([working(a), b.status, c.status], [true, 'queued', 'queued'])
  assert.equal(engine.startNow(c), 'started')
  assert.ok(working(a) && working(c))
  assert.equal(b.status, 'queued', 'only the one that was asked for')
  assert.deepEqual(order(engine), ['s-c', 's-a', 's-b'])
  assert.equal(engine.startNow(c), 'running')

  await engine.pause(b)
  assert.equal(engine.startNow(b), 'started', 'a paused one goes on too')
  assert.ok(working(b))
  assert.deepEqual(order(engine), ['s-b', 's-c', 's-a'])

  // Paused again: one more than the limit still runs, so nothing else starts.
  await engine.pause(b)
  assert.ok(working(a) && working(c))
  await engine.close()
  assert.deepEqual(order(make()), ['s-b', 's-c', 's-a'], 'the order is kept')
})

test('shift moves the chosen one in line, also while a filter hides others', async t => {
  const { make } = setup(t, { max: 1 })
  const engine = make()
  for (const name of ['f-apple', 'f-x', 'f-avocado', 'f-y', 'f-almond']) await engine.add(renamed(name), { all: true })
  const app = withApp(engine)
  type(app, '/f-a')
  press(app, 'return', 'down', 'down')
  assert.deepEqual(app.shown.map(e => e.name), ['f-apple', 'f-avocado', 'f-almond'])
  assert.equal(app.current.name, 'f-almond')

  app.onKey('K', { name: 'k', shift: true })
  assert.deepEqual(order(engine), ['f-apple', 'f-x', 'f-almond', 'f-avocado', 'f-y'], 'past the one shown above it, the hidden ones stay')
  assert.equal(app.current.name, 'f-almond', 'still chosen')
  app.onKey(undefined, { name: 'up', shift: true })
  assert.deepEqual(order(engine), ['f-almond', 'f-apple', 'f-x', 'f-avocado', 'f-y'])
  app.onKey(undefined, { name: 'up', shift: true })
  assert.match(app.ui.toast.text, /Already first/)

  type(app, '/') // typing in the filter again
  app.onKey(undefined, { name: 'down', shift: true })
  assert.deepEqual(order(engine), ['f-apple', 'f-almond', 'f-x', 'f-avocado', 'f-y'])
  assert.equal(app.ui.filter, 'f-a')
  press(app, 'escape')

  app.select(engine.entries.find(e => e.name === 'f-y'))
  app.onKey('J', { name: 'j', shift: true })
  assert.match(app.ui.toast.text, /Already last/)
  type(app, 'n')
  assert.match(app.ui.toast.text, /Starting now: f-y/)
  assert.ok(working(app.current))
  assert.equal(app.current.name, 'f-y', 'the cursor follows it')
  assert.deepEqual(order(engine), ['f-y', 'f-apple', 'f-almond', 'f-x', 'f-avocado'])
})
