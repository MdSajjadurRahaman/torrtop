// Runs the real app in a real terminal. Needs node-pty, which has native parts
// and is therefore not a dependency: npm install --no-save node-pty
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const pty = await import('node-pty').catch(err => {
  if (process.env.REQUIRE_PTY) throw err
})
const cli = path.join(import.meta.dirname, '..', 'src', 'cli.js')
const link = c => `magnet:?xt=urn:btih:${c.repeat(40)}&dn=${c}-quartz`

// On Windows node-pty keeps this process alive after the terminal has closed.
after(() => { setTimeout(() => process.exit(), 2000).unref() })

test('starts, takes a typed-in paste and a second copy, and quits', { skip: !pty && 'node-pty is not installed', timeout: 90_000 }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'torrent-terminal-'))
  const env = { ...process.env, TORRENT_HOME: home, TORRENT_OFFLINE: '1' }
  const term = pty.spawn(process.execPath, [cli, '--output', path.join(home, 'out')], { cols: 100, rows: 30, env })
  let seen = ''
  let code = null
  term.onData(d => { seen += d })
  const closed = new Promise(resolve => term.onExit(e => { code = e.exitCode; resolve() }))
  t.after(() => {
    if (code === null) term.kill()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  })
  const until = async (what, check) => {
    const end = Date.now() + 20_000
    while (!check()) {
      if (code !== null || Date.now() > end) throw new Error(`${what}: exit ${code}, screen ${JSON.stringify(seen.slice(-1500))}`)
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  const hashes = () => {
    try { return JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).entries.map(e => e.hash[0]).join('') } catch { return '' }
  }
  await until('start', () => seen.includes('\x1b[?1049h') && fs.existsSync(path.join(home, 'lock')) && /\d+;1H/.test(seen))
  await new Promise(resolve => setTimeout(resolve, 500))
  term.write(link('a')) // no paste markers, like some terminals on Windows
  await until('paste', () => hashes() === 'a')
  const { stdout } = await promisify(execFile)(process.execPath, [cli, link('b')], { env })
  assert.match(stdout, /already running/)
  await until('second copy', () => hashes() === 'ab')
  term.write('q')
  await until('question', () => seen.includes('downloads stop'))
  term.write('q')
  await closed
  assert.match(seen, /2 downloads are stopped until you run torrtop again/)
  assert.equal(code, 0)
  assert.ok(!fs.existsSync(path.join(home, 'lock')))
})
