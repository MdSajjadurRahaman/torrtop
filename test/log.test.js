// The background log, without starting a real background copy.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { logFile, openLog, work } from '../src/background.js'

function home (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'torrtop-log-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const write = (h, text, keep) => { const fd = openLog(h, keep); fs.writeSync(fd, text); fs.closeSync(fd) }

test('a new start keeps what the earlier one wrote', t => {
  const h = home(t)
  write(h, 'first failed: disk full\n')
  write(h, 'second started fine\n')
  const text = fs.readFileSync(logFile(h), 'utf8')
  assert.match(text, /^\S+ Starting in the background\nfirst failed: disk full\n\n\S+ Starting in the background\nsecond started fine\n$/)
})

test('a long log moves aside and a new one begins', t => {
  const h = home(t)
  write(h, 'x'.repeat(200), 100)
  write(h, 'newest\n', 100)
  assert.match(fs.readFileSync(`${logFile(h)}.old`, 'utf8'), /x{200}$/)
  assert.match(fs.readFileSync(logFile(h), 'utf8'), /^\S+ Starting in the background\nnewest\n$/)
})

test('torrent warnings go in the log once each, and not forever', async t => {
  const h = home(t)
  const inbox = path.join(h, 'inbox')
  fs.mkdirSync(inbox)
  const lines = []
  t.mock.method(console, 'log', text => lines.push(text.replace(/^\S+ /, '')))
  const film = { name: 'film\x1b[2J' }
  const song = { name: 'song' }
  const engine = Object.assign(new EventEmitter(), {
    entries: [],
    add: async () => {},
    start () {
      for (let i = 0; i < 3; i++) engine.emit('torrentWarning', film, new Error('tracker did not answer'))
      engine.emit('torrentWarning', song, new Error('tracker did not answer'))
      for (let i = 0; i < 60; i++) engine.emit('torrentWarning', song, new Error(`peer ${i} went away`))
    }
  })
  await work(engine, { home: h, inbox, signal: new AbortController().signal })
  assert.equal(lines[0], 'film: tracker did not answer', 'once, and the name cannot move the cursor')
  assert.equal(lines[1], 'song: tracker did not answer')
  assert.equal(lines.filter(l => l.startsWith('song')).length, 51, '50 warnings, then one line that says the rest is left out')
  assert.equal(lines.at(-1), 'song: more warnings, left out')
})
