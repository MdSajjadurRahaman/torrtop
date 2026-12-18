import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bytes, clean, duration, matching, parseSize, truncate, width } from '../src/format.js'

test('sizes and times', () => {
  assert.equal(bytes(0), '0 B')
  assert.equal(bytes(999_999), '1.00 MB')
  assert.equal(bytes(5_800_000_000), '5.80 GB')
  assert.equal(duration(337), '5m 37s')
  assert.equal(duration(Infinity), '--')
  assert.equal(parseSize('1.5M'), 1_500_000)
  assert.equal(parseSize('fast'), null)
})

test('names cannot control the terminal and measure correctly', () => {
  assert.equal(clean('a\x1b[2Jb\x07\u202Ec\n'), 'abc')
  assert.equal(clean('a\x1b]0;title\x07b\x1b[1;31mc\x1b[0m'), 'abc')
  assert.equal(width('\x1b[38;2;1;2;3mab\x1b[0m'), 2)
  assert.equal(width('映画'), 4)
  assert.equal(width(truncate('映画映画', 6)), 5)
})

test('finds names by all the words, in any order', () => {
  const list = ['Ubuntu.24.04.Desktop', 'ubuntu server', 'Debian', 'Cafe\u0301 \u6620\u753b'].map(name => ({ name }))
  const names = text => matching(list, text).map(e => e.name)
  assert.deepEqual(names('UBUNTU'), ['Ubuntu.24.04.Desktop', 'ubuntu server'])
  assert.deepEqual(names(' desktop  ubu '), ['Ubuntu.24.04.Desktop'])
  assert.deepEqual(names('caf\u00e9'), ['Cafe\u0301 \u6620\u753b'])
  assert.deepEqual(names('nothing'), [])
  assert.equal(matching(list, '  '), list)
})
