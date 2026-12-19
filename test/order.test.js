import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ahead, moved, place } from '../src/order.js'
import { inLine } from '../src/view.js'

const make = (...names) => names.map(n => ({ name: n, status: 'queued' }))
const names = list => list.map(e => e.name).join('')

test('moves one up or down, and stops at the ends', () => {
  const list = make('a', 'b', 'c', 'd')
  const [a, b, , d] = list
  assert.equal(names(moved(list, b, -1)), 'bacd')
  assert.equal(names(moved(list, b, 1)), 'acbd')
  assert.equal(names(moved(list, b, -5)), 'bacd') // no further than the top
  assert.equal(moved(list, a, -1), null)
  assert.equal(moved(list, d, 1), null)
  assert.equal(moved(list, b, 0), null)
  assert.equal(names(list), 'abcd') // the list itself is not changed
})

test('with a filter, it moves past the ones shown and the hidden ones stay put', () => {
  const list = make('a1', 'x', 'a2', 'y', 'a3', 'z')
  const shown = list.filter(e => e.name.startsWith('a'))
  const [a1, a2, a3] = shown
  assert.equal(names(moved(list, a3, -1, shown)), 'a1xa3a2yz')
  assert.equal(names(moved(list, a2, -1, shown)), 'a2a1xya3z')
  assert.equal(names(moved(list, a1, 1, shown)), 'xa2a1ya3z')
  assert.equal(names(moved(list, a2, 1, shown)), 'a1xya3a2z')
  assert.equal(moved(list, a1, -1, shown), null) // first of those shown
  assert.equal(moved(list, list[1], 1, shown), null) // hidden: not moved
})

test('start now puts it ahead of the first one that waits or works', () => {
  const list = make('done', 'run', 'q1', 'q2')
  list[0].status = 'done'
  list[1].status = 'downloading'
  assert.equal(names(ahead(list, list[3])), 'doneq2runq1')
  assert.equal(names(ahead(list, list[1])), 'donerunq1q2') // already first
  const paused = make('p', 'q')
  paused[0].status = 'paused'
  assert.equal(names(ahead(paused, paused[0])), 'pq') // ahead already
})

test('says where it waits', () => {
  const list = make('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm')
  list[0].status = 'downloading'
  assert.equal(place(list, list[0]), 0)
  assert.equal(place(list, list[1]), 1)
  assert.equal(inLine(list, list[0]), 'Waiting in line')
  assert.deepEqual(list.slice(1).map(e => inLine(list, e)),
    ['Next in line', '2nd in line', '3rd in line', '4th in line', '5th in line', '6th in line', '7th in line',
      '8th in line', '9th in line', '10th in line', '11th in line', '12th in line'])
  assert.equal(inLine([...make(...'abcdefghijklmnopqrstu')], make('v')[0]), 'Waiting in line')
})
