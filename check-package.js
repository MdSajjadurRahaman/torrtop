// Installs the packed app in an empty folder, the way people get it from npm,
// and checks that it runs and still refuses local addresses. This needs the
// internet, so it is not part of "npm test": npm run check-package
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import createTorrent from 'create-torrent'
import parseTorrent, { toTorrentFile } from 'parse-torrent'
import { promisify } from 'node:util'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'torrtop-package-'))
const shell = process.platform === 'win32' // npm is a .cmd file there
const npm = (args, cwd) => execFileSync('npm', args, { cwd, shell, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const version = JSON.parse(fs.readFileSync(new URL('package.json', import.meta.url))).version
const home = path.join(tmp, 'home')
const env = { ...process.env, TORRTOP_HOME: home, TORRTOP_OFFLINE: '1' }
const hits = []
const server = http.createServer((req, res) => { hits.push(req.url); res.writeHead(404).end() }).listen(0, '127.0.0.1')
let run

try {
  npm(['pack', '--pack-destination', tmp], import.meta.dirname)
  const app = path.join(tmp, 'app')
  fs.mkdirSync(app)
  fs.writeFileSync(path.join(app, 'package.json'), '{}')
  npm(['install', '--no-audit', '--no-fund', path.join('..', `torrtop-${version}.tgz`)], app)
  assert.equal(npm(['exec', '--no', '--', 'torrtop', '--version'], app).trim(), version)

  const installed = fs.readdirSync(path.join(app, 'node_modules'))
  assert.ok(!installed.includes('webtorrent') && !installed.includes('cross-fetch-ponyfill'), 'these must be built in')
  // In a process of its own: Windows cannot delete a native file that is loaded.
  execFileSync(process.execPath, ['-e', "require('fs-native-extensions')"], { cwd: path.join(app, 'node_modules', 'torrtop') })

  await once(server, 'listening')
  const { port } = server.address()
  const made = await promisify(createTorrent)(Buffer.alloc(50_000, 1), { name: 'a.bin', announceList: [] })
  const file = path.join(tmp, 'a.torrent')
  fs.writeFileSync(file, toTorrentFile({
    ...await parseTorrent(made), urlList: [`http://127.0.0.1:${port}/seed`, `http://localhost:${port}/name`]
  }))
  const cli = path.join(app, 'node_modules', 'torrtop', 'dist', 'cli.js')
  run = (...args) => execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' })
  run('--background', '--output', path.join(tmp, 'out'), file)
  const status = () => {
    try { return JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).entries[0]?.status } catch {}
  }
  for (const end = Date.now() + 20_000; status() !== 'downloading';) {
    assert.ok(Date.now() < end, `still ${status()}`)
    await sleep(50)
  }
  await sleep(1500) // time in which it would have asked
  assert.deepEqual(hits, [], 'it contacted a local address')
  console.log(`torrtop ${version} installs, runs and refuses local addresses.`)
} finally {
  try { run?.('--stop') } catch {}
  server.closeAllConnections()
  server.close()
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
