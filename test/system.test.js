import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expandHome, fileManager, folderProblem, freeSpace, inside, isRunning, revealCommand, safePath, shortPath } from '../src/system.js'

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

test('names the file manager of each system', () => {
  assert.equal(fileManager('darwin'), 'Finder')
  assert.equal(fileManager('win32'), 'File Explorer')
  assert.equal(fileManager('linux'), 'your file manager')
})

test('free space, also for a folder that does not exist yet', async t => {
  assert.ok(await freeSpace(path.join(os.tmpdir(), 'not-there', 'nor-this')) > 0)
  // Newer versions of Node report the size of the counted blocks separately.
  t.mock.method(fs.promises, 'statfs', async () => ({ bavail: 10, bsize: 4096, frsize: 512 }))
  assert.equal(await freeSpace(os.tmpdir()), 5120)
})

test('says why a folder cannot be used', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-'))
  try {
    const file = path.join(dir, 'file')
    fs.writeFileSync(file, '')
    assert.equal(folderProblem(dir), null)
    assert.equal(folderProblem(path.join(dir, 'new', 'deeper')), null, 'it is made later')
    assert.match(folderProblem(file), /file is a file, not a folder/)
    assert.match(folderProblem(path.join(file, 'below')), /is a file, not a folder/)
  } finally { fs.rmSync(dir, { recursive: true }) }
})

test('says when a folder may not be written to', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'permissions work differently' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-'))
  try {
    fs.chmodSync(dir, 0o500)
    assert.match(folderProblem(path.join(dir, 'new')), /No permission/)
  } finally { fs.chmodSync(dir, 0o700); fs.rmSync(dir, { recursive: true }) }
})

test('shortens the home folder', () => {
  assert.equal(shortPath(path.join(os.homedir(), 'a')), path.join('~', 'a'))
  assert.equal(shortPath(os.homedir()), '~')
  assert.equal(shortPath(`${os.homedir()}2`), `${os.homedir()}2`)
})
