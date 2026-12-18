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
