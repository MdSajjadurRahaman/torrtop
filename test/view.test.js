import os from 'node:os'
import path from 'node:path'

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { width } from '../src/format.js'
import { render } from '../src/view.js'
import * as theme from '../src/theme.js'

const entry = (status, extra = {}) => ({
  name: '映画 \x1b[2J' + 'long name '.repeat(20), status, dir: '/tmp/x', size: 1e9, got: 4e8, down: 2e6, up: 1e5,
  eta: 300, numPeers: 4, uploaded: 5, share: false, error: 'bad',
  files: Array.from({ length: 40 }, (_, i) => ({ path: `d/f${i}`, length: 1e6, selected: i % 2 === 0, done: i === 0 })), ...extra
})

const why = { short: 'Nobody connected has the missing parts', title: 'The 6 people connected do not have the parts you need.', tip: 'Leave it open. It goes on when somebody with the rest comes along.' }
const facts = { found: 8, connected: 6, useful: 0, trackers: 3, answered: 240, dht: 120, limit: 5e5, status: 'downloading' }
const limits = { type: 'limits', index: 0, down: '5M', up: '', slow: false }
const share = index => ({ type: 'share', entry: entry('seeding', { seeded: 7200 }), index, ratio: '1', hours: '24' })

test('every screen fills the window exactly, at any size', () => {
  const entries = ['metadata', 'choosing', 'queued', 'checking', 'downloading', 'paused', 'done', 'seeding', 'error'].map(s => entry(s))
  const rows = entries[0].files.map((file, i) => ({ file, i, on: true }))
  const modals = [null, { type: 'add', text: 'magnet:?'.repeat(40) }, { type: 'files', entry: entries[0], rows, index: 35 },
    { type: 'remove', entry: entries[0], index: 1 }, { type: 'help' }, { type: 'why', entry: { ...entries[0], why, facts } }, limits, share(1), share(2), { type: 'quit', watching: true }, { type: 'play', entry: entry('downloading'), rows: entry('x').files.map((file, i) => ({ file, i })), index: 35 }]
  for (const [w, h] of [[30, 8], [50, 14], [80, 24], [140, 45], [250, 70]]) {
    for (const [list, theme] of [[[], 'aurora'], [entries, 'aurora'], [entries, 'dawn']]) {
      for (const details of [false, true]) {
        for (const modal of modals) {
          for (const index of [0, 8]) {
            const ui = { theme, time: 3.3, entries: list, dir: '/tmp', index: list.length ? index : 0, top: 0, details, modal, toast: null, history: [1, 5, 3], pieces: () => ({ count: 100, has: i => i < 40 }) }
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
  assert.match(screen(140, 24).join('\n'), /4 people/)
})

test('details show the piece map and files in a standard window', () => {
  const text = screen(80, 24, { details: true }).join('\n')
  assert.match(text, /\u2580{20}/)
  assert.ok(text.match(/d\/f\d+/g)?.length >= 4, text)
})

test('every box fits with its closing line, at any height', () => {
  const modals = [{ type: 'add', text: '' }, { type: 'files', entry: entry('choosing'), rows: files(40), index: 35 },
    { type: 'remove', entry: entry('done'), index: 1 }, { type: 'help' }, { type: 'why', entry: entry('downloading', { why, facts }) }, limits, share(0), { type: 'quit', watching: true }, { type: 'play', entry: entry('downloading'), rows: entry('x').files.map((file, i) => ({ file, i })), index: 35 }]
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

test('a download that stands still says why on its card', () => {
  const stuck = entry('downloading', { down: 0, eta: Infinity, numPeers: 6, why, facts })
  for (const w of [50, 80]) assert.match(screen(w, 24, { entries: [stuck] }).join('\n'), /Nobody connected has the missing parts/)
  assert.match(screen(80, 24, { entries: [stuck] }).join('\n'), /w why/)
  assert.doesNotMatch(screen(80, 24, { entries: [{ ...stuck, down: 1e6, eta: 60 }] }).join('\n'), /Nobody connected/)
})

test('the explanation shows the reason, the evidence and what to do', () => {
  const at = (h, modal = {}) => screen(80, h, { modal: { type: 'why', entry: entry('downloading', { why, facts }), free: 212e9, ...modal } }).join('\n')
  const text = at(24)
  assert.match(text, /Why is it slow\?/)
  assert.match(text, /The 6 people connected do not have the parts you need\./)
  assert.match(text, /People +6 connected, 0 with parts you need/)
  assert.match(text, /Trackers +last answer 4m 0s ago/)
  assert.match(text, /Limit +500 KB\/s/)
  assert.match(text, /Disk +212 GB free/)
  assert.match(text, /Leave it open/)
  assert.match(at(24, { entry: entry('downloading', { why, facts: { ...facts, found: 0, connected: 0 } }) }), /People +nobody found yet/)
  assert.match(at(24, { free: 1e6 }), /Not enough space/)
  assert.doesNotMatch(text, /Queue/)
  assert.match(at(24, { entry: entry('downloading', { why, facts: { ...facts, gaveUpPlace: true } }) }), /Queue +the next in line may start meanwhile/)
  for (const part of [/do not have the parts/, /Leave it open/, /any key/]) assert.match(at(14), part, 'the essentials stay in a small window')
})

test('the limits box shows both limits and slow mode', () => {
  const text = screen(80, 24, { modal: limits }).join('\n')
  assert.match(text, /Download +5M/)
  assert.match(text, /Upload +no limit/)
  assert.match(text, /Slow mode +off/)
  assert.match(screen(80, 24, { modal: { ...limits, slow: true } }).join('\n'), /Slow mode +on.*500 KB\/s down, 100 KB\/s up/)
})

test('the top line reminds people of a limit', () => {
  const top = (w, value) => screen(w, 24, { limits: value })[1]
  assert.doesNotMatch(top(80, { down: -1, up: -1, slow: false }), /limit|slow/)
  assert.match(top(80, { down: 5e6, up: -1, slow: false }), /limited/)
  assert.match(top(80, { down: -1, up: -1, slow: true }), /slow mode/)
  assert.match(top(50, { down: -1, up: -1, slow: true }), /TORRTOP +slow +\u2193 4\.00 MB\/s +\u2191 200 KB\/s/)
})

test('help shows every key in a standard window', () => {
  const text = screen(80, 24, { modal: { type: 'help', top: 0 } }).join('\n')
  assert.match(text, /Change speed limits/)
  assert.match(text, /Save and quit/)
})

test('the file list shows where the files go', () => {
  const at = (w, h, extra) => screen(w, h, { modal: { type: 'files', entry: entry('choosing'), rows: files(40), index: 0, dir: '/movies/new', ...extra } }).join('\n')
  assert.match(at(80, 24), /Save in +\/movies\/new/)
  assert.match(at(80, 24), /tab folder/)
  assert.match(at(80, 14), /Save in +\/movies\/new/)
  const editing = at(80, 24, { editing: true, folder: '/a/' + 'long/'.repeat(30) + 'end' })
  assert.match(editing, /long\/end/, 'the end of a long path stays visible')
  assert.match(editing, /up\/down recent/)
})

test('the quit box says what stops', () => {
  const at = list => screen(80, 24, { entries: list, modal: { type: 'quit' } }).join('\n')
  const text = at([entry('downloading'), entry('queued'), entry('seeding')])
  assert.match(text, /2 downloads stop/)
  assert.match(text, /1 torrent is no longer shared/)
  assert.match(text, /q quit/)
  assert.match(text, /b keep downloading in the background/)
  assert.match(screen(50, 14, { modal: { type: 'quit', watching: true } }).join('\n'), /b keep downloading in the background[^]*q quit   esc stay/)
  assert.match(at([entry('downloading')]), /1 download stops/)
  assert.doesNotMatch(at([entry('downloading')]), /shared/)
})

test('the box to play shows what is ready', () => {
  const list = [{ path: 'one.mkv', length: 1e9, done: true }, { path: 'two.mkv', length: 1e9, got: 25e7 }]
  const text = screen(80, 24, { modal: { type: 'play', entry: entry('downloading'), rows: list.map((file, i) => ({ file, i })), index: 1 } }).join('\n')
  assert.match(text, /one\.mkv +ready/)
  assert.match(text, /\u203a two\.mkv +25%/)
  assert.match(text, /enter play/)
})

test('a filtered list shows what matches and how to get out', () => {
  const all = ['one fish', 'two fish', 'red car'].map(name => entry('downloading', { name }))
  const at = (extra, w = 80, h = 24) => screen(w, h, { entries: all, ...extra }).join('\n')
  const text = at({ filter: 'fish', index: 1 })
  assert.match(text, /one fish/)
  assert.doesNotMatch(text, /red car/)
  assert.match(text, /Filter +fish +2 of 3/)
  assert.match(text, /esc show all/)
  assert.match(text, /6\.00 MB\/s/, 'the speed on top is still that of all')
  assert.match(at({ filter: 'fi', typing: true }), /enter keep it/)
  assert.match(at({ filter: 'zebra' }), /Nothing in your list has that name/)
  assert.match(at({}, 80, 14), /1 more below, \/ to filter/)
  for (const [w, h] of [[50, 14], [80, 24], [140, 45]]) {
    for (const filter of ['', 'fish', 'zebra', 'long '.repeat(40)]) {
      for (const typing of [false, true]) {
        for (const details of [false, true]) {
          const lines = screen(w, h, { entries: all, filter, typing, details, index: 0 })
          assert.equal(lines.length, h)
          for (const l of lines) assert.equal(width(l), w)
        }
      }
    }
  }
})

const bottom = (w, e, extra) => screen(w, 24, { entries: [e], ...extra }).at(-1).trim()
const video = { files: [{ path: 'film.mkv', length: 1e9, selected: true, done: true }] }

test('the bottom line shows the keys that suit the chosen torrent', () => {
  assert.equal(bottom(80, entry('downloading')), 'a add   p pause   enter details   f files   r remove   ? help   q quit')
  for (const status of ['paused', 'error']) assert.match(bottom(80, entry(status)), /p resume/)
  assert.equal(bottom(80, entry('done', video)), 'a add   v play   o show   enter details   r remove   ? help   q quit')
  assert.doesNotMatch(bottom(140, entry('done')), /play|pause/, 'nothing to play, and nothing to pause')
  assert.doesNotMatch(bottom(140, entry('done', { files: [{ ...video.files[0], selected: false }] })), /play/)
  assert.match(bottom(140, entry('seeding', video)), /p pause.*v play.*o show/)
  assert.match(bottom(80, entry('choosing')), /enter choose files/)
  assert.doesNotMatch(bottom(140, entry('choosing')), /pause|details|f files/)
  assert.doesNotMatch(bottom(140, entry('metadata', { files: [] })), /f files/)
})

test('the bottom line keeps help and quit, and never cuts a label', () => {
  const statuses = ['metadata', 'choosing', 'queued', 'checking', 'downloading', 'paused', 'done', 'seeding', 'error']
  for (let w = 50; w <= 140; w++) {
    for (const status of statuses) assert.match(bottom(w, entry(status, video)), /^a add   .*\? help   q quit$/, `${status} at ${w} columns`)
    assert.match(bottom(w, entry('done'), { filter: 'zzz' }), /esc show all.*q quit$/, `no match at ${w} columns`)
  }
  assert.match(bottom(140, entry('downloading')), /\/ filter   l limits   \? help/)
})

test('folders below the user folder are shown with ~', () => {
  const dir = path.join(os.homedir(), 'Downloads', 'torrents')
  const short = path.join('~', 'Downloads', 'torrents')
  for (const extra of [{ details: true, entries: [entry('downloading', { dir })] }, { entries: [], dir }]) {
    const text = screen(100, 40, extra).join('\n')
    assert.ok(text.includes(short), text)
    assert.ok(!text.includes(os.homedir()), text)
  }
})

test('a light theme draws dark text and a light track for the bars', t => {
  const codes = name => {
    theme.useTheme(name)
    return { text: theme.fg(theme.TEXT), track: theme.bg(theme.TRACK) }
  }
  const dark = codes('aurora')
  const light = codes('paper')
  if (!dark.text) return t.skip('NO_COLOR is set')
  const drawn = render({
    theme: 'paper', time: 1, entries: [entry('downloading', { name: 'first' })], dir: '/tmp', index: 0, top: 0,
    details: false, modal: null, toast: null, history: [1, 5, 3], pieces: () => ({ count: 100, has: i => i < 40 })
  }, 80, 24).join('\n')
  assert.ok(drawn.includes(light.text) && drawn.includes(light.track))
  assert.ok(!drawn.includes(dark.text) && !drawn.includes(dark.track))
})

test('the box for sharing offers all four choices and explains the chosen one', () => {
  for (const [index, hint] of [[0, /as soon as the download is done/], [1, /gives back as much as it took/], [2, /2h 0m so far/], [3, /until you press s again/]]) {
    const text = screen(80, 24, { modal: share(index) }).join('\n')
    for (const choice of [/No\s+stop sharing/, /Until\s+1.?x uploaded/, /For\s+24.?\s?hours/, /Always\s+keep sharing/]) assert.match(text, choice)
    assert.match(text, hint)
  }
  const wrong = screen(80, 24, { modal: { ...share(1), ratio: '', error: 'Type a number above 0, such as 1 or 2.5' } }).join('\n')
  assert.match(wrong, /Type a number above 0/)
})

test('a torrent that shares until a goal says how far it is', () => {
  const at = e => screen(140, 24, { entries: [e], details: true }).join('\n')
  const ratio = at(entry('seeding', { share: true, goal: { ratio: 2 }, uploaded: 5e8 }))
  assert.match(ratio, /500 MB of 2\.00 GB shared/)
  assert.match(ratio, /shares until 2\.00 GB is uploaded/)
  const hours = at(entry('seeding', { share: true, goal: { hours: 24 }, seeded: 3600, uploaded: 5e8 }))
  assert.match(hours, /500 MB shared, stops in 23h 0m/)
  assert.match(hours, /shares for 24 hours when finished/)
  assert.match(at(entry('seeding', { share: true, goal: null, uploaded: 5e8 })), /500 MB shared {2}.*keeps sharing when finished/s)
  assert.match(at(entry('downloading')), /stops when finished/)
})

test('a waiting torrent says where it is in line, and offers to start now', () => {
  const entries = [entry('downloading', { name: 'one' }), entry('queued', { name: 'two' }), entry('queued', { name: 'three' })]
  const text = screen(100, 30, { entries, index: 2 }).join('\n')
  assert.match(text, /Next in line/)
  assert.match(text, /2nd in line/)
  assert.match(text, /n start now/)
  assert.match(screen(80, 24, { modal: { type: 'help', top: 0 } }).join('\n'), /start it now/)
})
