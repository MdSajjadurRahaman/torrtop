import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { holder, release, take } from '../src/lock.js'

function setup (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'lock')
}

test('takes a free lock and gives it back', t => {
  const lock = setup(t)
  assert.equal(holder(lock), null)
  assert.deepEqual(take(lock), { unclean: false })
  release(lock)
  assert.ok(!fs.existsSync(lock))
})

test('a lock that a crash left behind is taken over, and reported', t => {
  const lock = setup(t)
  fs.writeFileSync(lock, '999999999')
  assert.equal(holder(lock), null)
  assert.deepEqual(take(lock), { unclean: true })
})

test('a lock of a running copy stays, and says how that one runs', t => {
  const lock = setup(t)
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000) // torrent'], { stdio: 'ignore' })
  t.after(() => other.kill())
  fs.writeFileSync(lock, String(other.pid))
  assert.deepEqual(holder(lock), { pid: other.pid, background: false })
  fs.writeFileSync(lock, `${other.pid} background`)
  assert.deepEqual(holder(lock), { pid: other.pid, background: true })
  assert.equal(take(lock), null)
  release(lock)
  assert.ok(fs.existsSync(lock), 'only its owner removes it')
})
