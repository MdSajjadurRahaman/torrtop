import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dataFolder, fromEnv } from '../src/home.js'

function setup (t) {
  const user = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'))
  t.after(() => fs.rmSync(user, { recursive: true, force: true }))
  const old = path.join(user, '.torrent-tui')
  const make = dir => { fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'state.json'), path.basename(dir)) }
  return { user, old, now: path.join(user, '.torrtop'), make }
}

test('a new user gets the new folder', t => {
  const { user, now } = setup(t)
  assert.equal(dataFolder(user), now)
})

test('the list of the older version moves along', t => {
  const { user, old, now, make } = setup(t)
  make(old)
  assert.equal(dataFolder(user), now)
  assert.equal(fs.readFileSync(path.join(now, 'state.json'), 'utf8'), '.torrent-tui')
  assert.ok(!fs.existsSync(old))
})

test('a newer list is never replaced', t => {
  const { user, old, now, make } = setup(t)
  make(old)
  make(now)
  assert.equal(dataFolder(user), now)
  assert.equal(fs.readFileSync(path.join(now, 'state.json'), 'utf8'), '.torrtop')
  assert.ok(fs.existsSync(old))
})

test('nothing moves while the older version runs', t => {
  const { user, old, make } = setup(t)
  make(old)
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000) // torrent'], { stdio: 'ignore' })
  t.after(() => other.kill())
  fs.writeFileSync(path.join(old, 'lock'), String(other.pid))
  assert.throws(() => dataFolder(user), /still running/)
  assert.ok(fs.existsSync(old))
})

test('settings from the environment take the new name first, then the older one', () => {
  assert.equal(fromEnv('HOME', { TORRTOP_HOME: '/new', TORRENT_HOME: '/old' }), '/new')
  assert.equal(fromEnv('HOME', { TORRENT_HOME: '/old' }), '/old')
  assert.equal(fromEnv('HOME', { TORRTOP_HOME: '', TORRENT_HOME: '/old' }), '/old', 'empty counts as not set')
  assert.equal(fromEnv('OFFLINE', { TORRENT_OFFLINE: '' }), undefined)
  assert.equal(fromEnv('OFFLINE', {}), undefined)
})
