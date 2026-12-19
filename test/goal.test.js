import { test } from 'node:test'
import assert from 'node:assert/strict'
import { goalMet, goalText, goalWords, readGoal, validGoal } from '../src/goal.js'

test('reads a goal as a number of times what it downloaded, or of hours', () => {
  assert.deepEqual(readGoal('1x'), { ratio: 1 })
  assert.deepEqual(readGoal(' 2.5X '), { ratio: 2.5 })
  assert.deepEqual(readGoal('24h'), { hours: 24 })
  assert.deepEqual(readGoal('2d'), { hours: 48 })
  for (const bad of ['', 'x', '1', '0x', '0h', '-1x', '1.x', '1y', 'soon', '1x 2h', '9999999x']) {
    assert.equal(readGoal(bad), null, bad)
  }
})

test('writes a goal back the way it is typed, and in words', () => {
  for (const text of ['1x', '0.5x', '24h', '1.5h']) assert.equal(goalText(readGoal(text)), text)
  assert.equal(goalText(null), '')
  assert.equal(goalWords({ ratio: 1 }), 'until it has uploaded as much as it downloaded')
  assert.equal(goalWords({ ratio: 2 }), 'until it has uploaded 2 times what it downloaded')
  assert.equal(goalWords({ hours: 1 }), 'for 1 hour')
  assert.equal(goalWords({ hours: 48 }), 'for 48 hours')
  assert.equal(goalWords(null), 'until you stop it')
})

test('only goals of the right shape count, as a saved list may hold anything', () => {
  assert.ok(validGoal({ ratio: 1 }))
  assert.ok(validGoal({ hours: 0.5 }))
  for (const bad of [null, undefined, 1, 'x', {}, { ratio: 0 }, { ratio: 'x' }, { hours: -1 }, { hours: Infinity }, { ratio: 1, hours: 2 }, { days: 1 }]) {
    assert.ok(!validGoal(bad), JSON.stringify(bad))
  }
})

test('a goal is met once it has uploaded enough, or shared long enough', () => {
  const entry = { size: 1000, uploaded: 999, seeded: 0, goal: { ratio: 1 } }
  assert.ok(!goalMet(entry))
  assert.ok(goalMet({ ...entry, uploaded: 1000 }))
  assert.ok(goalMet({ ...entry, goal: { ratio: 0.5 }, uploaded: 500 }))
  assert.ok(!goalMet({ ...entry, goal: { hours: 1 }, seeded: 3599 }))
  assert.ok(goalMet({ ...entry, goal: { hours: 1 }, seeded: 3600 }))
  assert.ok(!goalMet({ ...entry, goal: null, uploaded: 1e9 }), 'without a goal it shares on')
})

test('short goals keep their digits', () => {
  assert.equal(goalText({ hours: 0.001 }), '0.001h')
  assert.equal(goalText({ ratio: 1 / 3 }), '0.3333x')
})
