import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openCommand, playable, playerFor } from '../src/player.js'

const on = (platform, files, env = {}) => ({ platform, env: { PATH: platform === 'win32' ? 'C:\\bin' : '/usr/bin:relative', HOME: '/home/me', ...env }, exists: f => files.includes(f) })
const url = 'http://127.0.0.1:1/x/film.mkv'

test('knows video and audio by their names', () => {
  for (const name of ['a/Film.MKV', 'b.mp4', 'c.flac']) assert.ok(playable(name), name)
  for (const name of ['a.exe', 'mp4', 'a.mp4.exe', 'a.m3u', 'readme.txt', 'a.srt']) assert.ok(!playable(name), name)
})

test('prefers mpv, then VLC, wherever the system keeps them', () => {
  assert.deepEqual(playerFor(url, on('linux', ['/usr/bin/vlc', '/usr/bin/mpv'])), { name: 'mpv', command: ['/usr/bin/mpv', ['--force-window=yes', url]] })
  assert.deepEqual(playerFor(url, on('linux', ['/usr/bin/vlc'])), { name: 'VLC', command: ['/usr/bin/vlc', [url]] })
  const vlc = '/Applications/VLC.app/Contents/MacOS/VLC'
  assert.deepEqual(playerFor(url, on('darwin', [vlc])), { name: 'VLC', command: [vlc, [url]] })
  const win = 'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe'
  assert.deepEqual(playerFor(url, on('win32', [win], { ProgramFiles: 'C:\\Program Files' })), { name: 'VLC', command: [win, [url]] })
  assert.equal(playerFor(url, on('linux', ['relative/mpv'])), null, 'never from the current folder')
})

test('without a player, the browser plays what it can', () => {
  const mp4 = 'http://127.0.0.1:1/x/film.mp4'
  assert.deepEqual(playerFor(mp4, on('darwin', [])), { name: 'your browser', command: ['open', [mp4]] })
  assert.equal(playerFor(url, on('darwin', [])), null)
  assert.deepEqual(openCommand('/a/b.mkv', 'linux'), ['xdg-open', ['/a/b.mkv']])
})

test('IINA is told not to read its empty input', () => {
  const iina = '/Applications/IINA.app/Contents/MacOS/iina-cli'
  assert.deepEqual(playerFor(url, on('darwin', [iina])), { name: 'IINA', command: [iina, ['--no-stdin', url]] })
})
