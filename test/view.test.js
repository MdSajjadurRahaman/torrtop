import { test } from 'node:test'
import assert from 'node:assert/strict'
import { width } from '../src/format.js'
import { render } from '../src/view.js'

const entry = (status, extra = {}) => ({
  name: '映画 \x1b[2J' + 'long name '.repeat(20), status, dir: '/tmp/x', size: 1e9, got: 4e8, down: 2e6, up: 1e5,
  eta: 300, numPeers: 4, uploaded: 5, share: false, error: 'bad',
  files: Array.from({ length: 40 }, (_, i) => ({ path: `d/f${i}`, length: 1e6, selected: i % 2 === 0, done: i === 0 })), ...extra
})

test('every screen fills the window exactly, at any size', () => {
  const entries = ['metadata', 'choosing', 'queued', 'checking', 'downloading', 'paused', 'done', 'seeding', 'error'].map(s => entry(s))
  const rows = entries[0].files.map((file, i) => ({ file, i, on: true }))
  const modals = [null, { type: 'add', text: 'magnet:?'.repeat(40) }, { type: 'files', entry: entries[0], rows, index: 35 },
    { type: 'remove', entry: entries[0], index: 1 }, { type: 'help' }]
  for (const [w, h] of [[30, 8], [50, 14], [80, 24], [140, 45], [250, 70]]) {
    for (const list of [[], entries]) {
      for (const details of [false, true]) {
        for (const modal of modals) {
          for (const index of [0, 8]) {
            const ui = { theme: 'aurora', time: 3.3, entries: list, dir: '/tmp', index: list.length ? index : 0, top: 0, details, modal, toast: null, history: [1, 5, 3], pieces: () => ({ count: 100, has: i => i < 40 }) }
            const lines = render(ui, w, h)
            assert.equal(lines.length, h)
            for (const l of lines) {
              assert.equal(width(l), w, `${w}x${h} ${modal?.type} details=${details}`)
              assert.ok(!l.includes('\x1b[2J'))
            }
          }
        }
      }
    }
  }
})

const plain = lines => lines.map(l => l.replace(/\x1b\[[0-9;]*m/g, ''))
const screen = (w, h, extra = {}) => plain(render({
  theme: 'aurora', time: 1, entries: [entry('downloading', { name: 'first' }), entry('paused', { name: 'second' })], dir: '/tmp',
  index: 0, top: 0, details: false, modal: null, toast: null, history: [1, 5, 3], pieces: () => ({ count: 100, has: i => i < 40 }), ...extra
}, w, h))
const files = (n, extra) => Array.from({ length: n }, (_, i) => ({ i, on: true, file: { path: `f${i}`, length: 1e9, ...extra } }))

test('the time left stays visible in narrow windows', () => {
  for (const w of [50, 60, 80, 140]) {
    const line = screen(w, 24).find(l => l.includes('\u2193') && l.includes('left'))
    assert.match(line, /2\.00 MB\/s.*5m 0s left/, `${w} columns`)
    assert.ok(!line.includes('\u2026'), `${w} columns: ${line}`)
  }
  assert.match(screen(140, 24).join('\n'), /4 peers/)
})

test('details show the piece map and files in a standard window', () => {
  const text = screen(80, 24, { details: true }).join('\n')
  assert.match(text, /\u2580{20}/)
  assert.ok(text.match(/d\/f\d+/g)?.length >= 4, text)
})

test('every box fits with its closing line, at any height', () => {
  const modals = [{ type: 'add', text: '' }, { type: 'files', entry: entry('choosing'), rows: files(40), index: 35 },
    { type: 'remove', entry: entry('done'), index: 1 }, { type: 'help' }]
  for (const h of [14, 16, 17, 18, 19, 24, 40]) {
    for (const modal of modals) assert.ok(screen(80, h, { modal: { ...modal } }).some(l => l.includes('\u2570')), `${modal.type} at ${h} rows`)
  }
})

test('help scrolls to its last line', () => {
  const modal = { type: 'help', top: 0 }
  assert.doesNotMatch(screen(80, 16, { modal }).join('\n'), /Save and quit/)
  modal.top = 99
  assert.match(screen(80, 16, { modal }).join('\n'), /Save and quit/)
  assert.ok(modal.top < 12, 'does not scroll past the end')
})

test('the file list compares the size with the free space', () => {
  const at = (free, rows = files(3)) => screen(80, 24, { modal: { type: 'files', entry: entry('choosing'), rows, index: 0, free } }).join('\n')
  assert.match(at(9e9), /3\.00 GB, 9\.00 GB free/)
  assert.doesNotMatch(at(9e9), /Not enough/)
  assert.match(at(2e9), /Not enough space: needs 3\.00 GB, 2\.00 GB free/)
  assert.doesNotMatch(at(2e9, files(3, { got: 5e8 })), /Not enough/, 'what is already here needs no more space')
  assert.doesNotMatch(at(0, files(3, { done: true })), /Not enough/)
  assert.doesNotMatch(at(undefined), /free/)
})
