import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { expandHome, inside, isRunning, revealCommand, safePath } from '../src/system.js'

test('replaces names that Windows cannot save', () => {
  const cases = {
    'Show\\Part 1: Start\\a?.mkv': 'Show\\Part 1_ Start\\a_.mkv',
    'plan.': 'plan_',
    'list \\x': 'list_\\x',
    'nul.txt': '_nul.txt',
    'COM1': '_COM1',
    'console.log': 'console.log',
    'C:\\x': 'C_\\x',
    'fine\\r\u00e9sum\u00e9 (1).pdf': 'fine\\r\u00e9sum\u00e9 (1).pdf'
  }
  for (const [from, to] of Object.entries(cases)) assert.equal(safePath(from, true), to)
  assert.equal(safePath('a:b/plan.', false), 'a:b/plan.')
})

test('recognises a running copy', () => {
  assert.ok(isRunning(process.pid, /node/))
  assert.ok(!isRunning(process.pid, /no-such-command-line/))
  const { pid } = spawnSync(process.execPath, ['--version'])
  assert.ok(!isRunning(pid, /node/))
})

test('file manager commands', () => {
  assert.deepEqual(revealCommand('/a/b c', 'darwin').slice(0, 2), ['open', ['-R', '/a/b c']])
  const [cmd, args, options] = revealCommand('C:\\a\\b c, d', 'win32')
  assert.match(cmd, /\\explorer\.exe$/)
  assert.deepEqual([args, options], [['/select,"C:\\a\\b c, d"'], { windowsVerbatimArguments: true }])
})

test('folders', () => {
  const root = path.parse(process.cwd()).root
  assert.ok(inside(root, path.join(root, 'a')))
  assert.ok(!inside(path.join(root, 'a'), path.join(root, 'ab')))
  assert.equal(expandHome('~/x'), path.join(os.homedir(), 'x'))
  assert.equal(expandHome('~x'), '~x')
})
