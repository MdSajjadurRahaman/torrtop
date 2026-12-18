import { test } from 'node:test'
import assert from 'node:assert/strict'
import { notification, title } from '../src/notify.js'

test('terminals that can show a notification get one, all others ring the bell', () => {
  const plain = '\x07\x1b]9;Finished: film\x1b\\'
  assert.equal(notification('Finished: film', { TERM_PROGRAM: 'iTerm.app' }), plain)
  assert.equal(notification('Finished: film', { TERM_PROGRAM: 'ghostty' }), plain)
  assert.equal(notification('Finished: film', { TERM_PROGRAM: 'WezTerm' }), plain)
  const kitty = notification('Finished: film', { TERM: 'xterm-kitty' })
  assert.equal(Buffer.from(/^\x07\x1b\]99;i=torrent:e=1;(.*)\x1b\\$/.exec(kitty)[1], 'base64').toString(), 'Finished: film')
  for (const env of [{}, { TERM_PROGRAM: 'Apple_Terminal' }, { WT_SESSION: 'x' }, { TERM_PROGRAM: 'iTerm.app', TMUX: 'x' }, { TERM: 'xterm-kitty', TMUX: 'x' }]) {
    assert.equal(notification('Finished: film', env), '\x07')
  }
})

test('a name cannot end the notification early or make it huge', () => {
  const text = notification('Finished: a\x1b\\\x1b]0;evil\x07b\x9c' + 'long '.repeat(200), { TERM_PROGRAM: 'ghostty' })
  assert.equal(text.match(/\x1b/g).length, 2)
  assert.equal(text.match(/\x07/g).length, 1)
  assert.ok(!text.includes('\x9c'))
  assert.ok(text.length < 200)
})

test('the window title counts', () => {
  const e = (status, got, size) => ({ status, got, size })
  assert.equal(title([], 0), 'Torrent')
  assert.equal(title([e('done', 5, 5), e('paused', 1, 5)], 0), 'Torrent')
  assert.equal(title([e('downloading', 1, 4), e('downloading', 2, 4), e('done', 9, 9)], 0), '37%, 2 downloading')
  assert.equal(title([e('downloading', 1, 4)], 2), '2 finished, 1 downloading (25%)')
  assert.equal(title([], 1), '1 finished')
})
