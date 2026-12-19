import { test } from 'node:test'
import assert from 'node:assert/strict'
import { width } from '../src/format.js'
import { explain } from '../src/why.js'

// A download that has been standing still for a while.
const still = {
  status: 'downloading', age: 120, down: 0, total: 0, limit: -1, found: 0, connected: 0, useful: 0, open: 0,
  trackers: 3, answered: null, dht: 50, private: false, active: 1, max: 3, error: null
}
const cases = [
  ['just started', { age: 5 }, /Still looking/, 'Looking for people'],
  ['nothing answers', { dht: 0 }, /No tracker or other helper has answered/],
  ['no way to look', { trackers: 0, dht: null }, /no way to find people/i],
  ['nobody has it', { answered: 10 }, /Nobody who has this has been found/],
  ['found, none answers', { found: 8 }, /8 people were found, but none of them answers/],
  ['one found', { found: 1 }, /1 person was found, but does not answer/],
  ['nobody has the rest', { found: 8, connected: 6 }, /6 people connected do not have the parts you need/],
  ['one without the rest', { found: 1, connected: 1 }, /The 1 person connected does not have the parts you need/],
  ['all make us wait', { connected: 6, useful: 4 }, /4 people have what you need, but are making you wait/],
  ['unclear', { connected: 6, useful: 4, open: 2 }, /reason is not clear/],
  ['own limit', { connected: 6, useful: 4, open: 2, down: 90e3, total: 95e3, limit: 100e3 }, /Your own speed limit of 100 KB\/s/],
  ['slow mode', { connected: 6, useful: 4, open: 2, down: 490e3, total: 490e3, limit: 500e3, slow: true }, /Slow mode/],
  ['limit, but far from it', { connected: 6, useful: 4, open: 2, down: 1e3, total: 1e3, limit: 100e3 }, /It is moving/],
  ['moving', { connected: 6, useful: 4, open: 2, down: 5e6, total: 5e6 }, /It is moving/],
  ['magnet, nobody', { status: 'metadata', answered: 10 }, /Nobody who has this has been found/],
  ['magnet, connected', { status: 'metadata', found: 3, connected: 2 }, /2 people are connected, but none has sent the details/],
  ['queued', { status: 'queued', active: 3 }, /3 downloads at the same time/],
  ['checking', { status: 'checking' }, /Reading the files/],
  ['paused', { status: 'paused' }, /paused/],
  ['stopped', { status: 'error', error: 'The disk is full' }, /The disk is full/],
  ['done', { status: 'done' }, /finished/],
  ['seeding', { status: 'seeding' }, /finished/]
]

for (const [name, facts, title, short] of cases) {
  test(`explains: ${name}`, () => {
    const why = explain({ ...still, ...facts })
    assert.match(why.title, title)
    assert.ok(why.tip.length > 10, 'says what to do')
    if (short) assert.equal(why.short, short)
    if (why.short) assert.ok(width(why.short) <= 46, `${why.short} fits the narrowest window`)
  })
}

test('a private torrent is not told to rely on other helpers', () => {
  assert.match(explain({ ...still, private: true, dht: null }).title, /No tracker has answered/)
})

test('says where to change the limit', () => {
  const f = { ...still, connected: 6, useful: 4, open: 2, down: 90e3, total: 95e3, limit: 100e3 }
  assert.match(explain(f).tip, /Press l/)
  assert.match(explain({ ...f, slow: true, limit: 500e3, total: 480e3 }).tip, /Press l/)
})

test('tells you how to start a waiting download now', () => {
  assert.match(explain({ ...still, status: 'queued' }).tip, /Press n to start it now/)
})
