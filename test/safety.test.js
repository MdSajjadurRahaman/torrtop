import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import dgram from 'node:dgram'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import WebTorrent from 'webtorrent'
import parseTorrent, { toTorrentFile } from 'parse-torrent'
import fetch from '../stubs/cross-fetch-ponyfill/index.js'
import { Engine } from '../src/engine.js'
import { isLocal, publicTrackers } from '../src/network.js'

const offline = { dht: false, tracker: false, lsd: false, utPex: false, natUpnp: false, natPmp: false, utp: false }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'torrent-safety-'))
const body = randomBytes(200_000)
let seeder, seed, server, base, hits

before(async () => {
  const src = path.join(tmp, 'file.bin')
  fs.writeFileSync(src, body)
  seeder = new WebTorrent(offline)
  seed = await new Promise(resolve => seeder.seed(src, { announce: [] }, resolve))
  // Stands in for a router or another device on the home network.
  hits = []
  server = http.createServer((req, res) => {
    hits.push(req.url)
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? '') ?? [null, 0, body.length - 1]
    res.writeHead(206).end(body.subarray(Number(from), Number(to) + 1))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = `127.0.0.1:${server.address().port}`
})
after(async () => {
  server.closeAllConnections()
  server.close()
  await new Promise(resolve => seeder.destroy(resolve))
  fs.rmSync(tmp, { recursive: true, force: true })
})

let n = 0
function makeEngine (t, client = {}) {
  const root = path.join(tmp, `run${n++}`)
  const engine = new Engine({ home: path.join(root, 'home'), dir: path.join(root, 'out'), client: { ...offline, ...client } })
  t.after(() => engine.close())
  return engine
}
async function torrentWith (extra) {
  const file = path.join(tmp, `t${n++}.torrent`)
  fs.writeFileSync(file, toTorrentFile({ ...await parseTorrent(seed.torrentFile), ...extra }))
  return file
}
async function until (check, ms = 10_000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

test('a torrent cannot make the app contact local devices over the web', async t => {
  hits.length = 0
  const port = base.split(':')[1]
  const engine = makeEngine(t, { tracker: {} })
  const file = await torrentWith({
    urlList: [`http://${base}/seed`, `http://localhost:${port}/name`, `http://2130706433:${port}/number`],
    announce: [`http://${base}/announce`]
  })
  const e = await engine.add(file, { all: true })
  await engine.add(`magnet:?xt=urn:btih:${'a'.repeat(40)}&xs=http://${base}/xs`)
  await until(() => e.status === 'downloading')
  await new Promise(resolve => setTimeout(resolve, 700))
  assert.deepEqual(hits, [])
})

test('a torrent cannot make the app contact local devices over UDP', async t => {
  let packets = 0
  const socket = dgram.createSocket('udp4').on('message', () => packets++).bind(0, '127.0.0.1')
  await once(socket, 'listening')
  t.after(() => socket.close())
  const engine = makeEngine(t, { tracker: {} })
  const { port } = socket.address()
  const e = await engine.add(await torrentWith({ announce: [
    `udp://127.0.0.1:${port}/a`, `udp://localhost:${port}/b`,
    // Read as example.com by some URL rules and as 127.0.0.1 by others.
    `UDP://example.com\\@127.0.0.1:${port}/c`
  ] }), { all: true })
  await until(() => e.status === 'downloading')
  await new Promise(resolve => setTimeout(resolve, 700))
  assert.equal(packets, 0)
})

test('finished files carry the downloaded mark', { skip: !['darwin', 'win32'].includes(process.platform) }, async t => {
  const engine = makeEngine(t)
  let finished = false
  engine.on('finished', () => { finished = true })
  const e = await engine.add(await torrentWith({}), { all: true })
  e.torrent.once('ready', () => e.torrent.addPeer(`127.0.0.1:${seeder.torrentPort}`))
  await until(() => finished)
  if (process.platform === 'win32') {
    return assert.match(fs.readFileSync(`${engine.diskPaths(e)[0]}:Zone.Identifier`, 'utf8'), /ZoneId=3/)
  }
  const mark = execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', engine.diskPaths(e)[0]], { encoding: 'utf8' })
  assert.match(mark, /^0081;[0-9a-f]{8};torrent-tui;/)
})

test('knows local addresses from public ones', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.0.1', '169.254.169.254', '0.0.0.0', '::1', '[::1]',
    'fe80::1%en0', 'fd00::1', '::ffff:192.168.0.1', '::192.168.0.1', '64:ff9b::192.168.0.1', '64:ff9b:1::1.1.1.1',
    '2002:c0a8:1::1']) assert.ok(isLocal(ip), ip)
  for (const ip of ['1.1.1.1', '172.32.0.1', '192.169.0.1', '2606:4700::1111', '::ffff:1.1.1.1',
    '64:ff9b::1.1.1.1', '2002:101:101::1']) assert.ok(!isLocal(ip), ip)
  const ok = ['udp://tracker.example.org:1337/announce', 'https://1.1.1.1/announce']
  assert.deepEqual(publicTrackers([...ok, 'udp://192.168.0.1:80', 'udp://[::1]:80', 'nonsense']), ok)
})

test('devices that share our IPv6 prefix are local, whatever the prefix', t => {
  t.mock.method(os, 'networkInterfaces', () => ({
    lo0: [{ family: 'IPv6', address: '::1', internal: true }],
    en0: ['2002:101:101:1::5', '2606:4700:1:2::5', '64:ff9b::5'].map(address => ({ family: 'IPv6', address, internal: false }))
  }))
  for (const ip of ['2002:101:101:1::9', '2606:4700:1:2::9', '64:ff9b::1.1.1.1']) assert.ok(isLocal(ip), ip)
  for (const ip of ['2002:101:101:2::9', '2606:4700:1:3::9', '::ffff:1.1.1.1']) assert.ok(!isLocal(ip), ip)
})

test('web requests explain that a local address was refused', async () => {
  await assert.rejects(fetch(`http://${base}/`), /local address/)
  await assert.rejects(fetch(`http://localhost:${base.split(':')[1]}/`), /local address/)
})

test('every package that handles torrent addresses uses the guarded requests', () => {
  const real = (...from) => {
    const start = fs.realpathSync(path.join(import.meta.dirname, '..', 'node_modules'))
    let dir = start
    for (const name of from) dir = resolvePackage(dir, name)
    return dir
  }
  const guarded = fs.realpathSync(path.join(import.meta.dirname, '..', 'stubs', 'cross-fetch-ponyfill'))
  for (const chain of [['webtorrent'], ['parse-torrent'], ['webtorrent', 'torrent-discovery', 'bittorrent-tracker']]) {
    assert.equal(real(...chain, 'cross-fetch-ponyfill'), guarded, chain.join(' > '))
  }
  // Opening a port means talking to the router, which is a local device.
  assert.notEqual(real('webtorrent', '@silentbot1/nat-api', 'cross-fetch-ponyfill'), guarded)
})

// Finds a package the way Node does: nearest node_modules first, then upwards.
function resolvePackage (from, name) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const at = path.basename(dir) === 'node_modules' ? path.join(dir, name) : path.join(dir, 'node_modules', name)
    if (fs.existsSync(at)) return fs.realpathSync(at)
    if (dir === path.dirname(dir)) throw new Error(`${name} not found`)
  }
}
