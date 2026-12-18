import { test } from 'node:test'
import assert from 'node:assert/strict'
import { effective, limitText, readLimit, SLOW } from '../src/limits.js'

test('reads what people type as a limit', () => {
  assert.equal(readLimit(''), -1)
  assert.equal(readLimit('  '), -1)
  assert.equal(readLimit('500k'), 500_000)
  assert.equal(readLimit('1.5M'), 1_500_000)
  for (const bad of ['5', '0', '9k', 'fast', '5.']) assert.equal(readLimit(bad), null, bad)
})

test('shows a limit the way people type it', () => {
  for (const text of ['', '500k', '1.5M', '10M', '2G', '1234k']) assert.equal(limitText(readLimit(text)), text === '1234k' ? '1.234M' : text)
  assert.equal(readLimit(limitText(1_234_567)), 1_234_567, 'nothing is lost')
  assert.equal(readLimit(limitText(12_345)), 12_345)
})

test('slow mode never makes anything faster', () => {
  assert.equal(effective({ down: -1, up: -1, slow: true }, 'down'), SLOW.down)
  assert.equal(effective({ down: 50_000, up: -1, slow: true }, 'down'), 50_000)
  assert.equal(effective({ down: 50e6, up: -1, slow: true }, 'down'), SLOW.down)
  assert.equal(effective({ down: 50e6, up: -1, slow: false }, 'down'), 50e6)
  assert.equal(effective({ down: 50e6, up: -1, slow: false }, 'up'), -1)
})
