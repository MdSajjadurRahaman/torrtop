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
