import { bytes, clean, duration, matching, missing, pad, padStart, spaceProblem, speed, truncate, unfinished, width } from './format.js'
import { goalWords, target, timeLeft } from './goal.js'
import { effective, SLOW } from './limits.js'
import { place } from './order.js'
import { playable } from './player.js'
import { fileManager, shortPath } from './system.js'
import {
  BAD, DIM, EMPTY, FAINT, GOOD, QUIET, RESET, TEXT, THEMES, TRACK, bg, bold, fg, gradient, gradientText, mix, paint, useTheme, wave
} from './theme.js'

const LOGO = [
  '████████╗ ██████╗ ██████╗ ██████╗ ████████╗ ██████╗ ██████╗ ',
  '╚══██╔══╝██╔═══██╗██╔══██╗██╔══██╗╚══██╔══╝██╔═══██╗██╔══██╗',
  '   ██║   ██║   ██║██████╔╝██████╔╝   ██║   ██║   ██║██████╔╝',
  '   ██║   ██║   ██║██╔══██╗██╔══██╗   ██║   ██║   ██║██╔═══╝ ',
  '   ██║   ╚██████╔╝██║  ██║██║  ██║   ██║   ╚██████╔╝██║     ',
  '   ╚═╝    ╚═════╝ ╚═╝  ╚═╝╚═╝  ╚═╝   ╚═╝    ╚═════╝ ╚═╝     '
]
const SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉']

export const HELP = [
  ['a', 'Add a magnet link, .torrent file or web address'],
  ['paste / drop', 'Pasting a link or dropping a file adds it directly'],
  ['up / down', 'Move through the list, or with shift move it in line'],
  ['/', 'Filter the list by name'],
  ['enter', 'Show or hide details'],
  ['p, space, n', 'Pause or resume, or (n) start it now without waiting'],
  ['w', 'Why is it slow? Shows the reason and what to do'],
  ['v', 'Play a video or music, also while it downloads'],
  ['f', 'Choose which files to download'],
  ['s', 'Share after it finishes: no, until a goal, or always'],
  ['o', `Show the files in ${fileManager()}`],
  ['r, u', 'Remove from the list, or undo that for 10 seconds'],
  ['l', 'Change speed limits, or switch on slow mode'],
  ['t', 'Change colours'],
  ['q', 'Save and quit, or go on in the background']
]

// Cuts or pads a coloured line to exactly w columns.
export function fit (line, w) {
  const have = width(line)
  if (have <= w) return line + ' '.repeat(w - have)
  let out = ''
  let used = 0
  for (const [part] of line.matchAll(/\x1b\[[0-9;]*m|[^\x1b]+/g)) {
    if (part[0] === '\x1b') { out += part; continue }
    const piece = width(part) + used > w ? truncate(part, w - used) : part
    out += piece
    used += width(piece)
  }
  return out + RESET + ' '.repeat(Math.max(0, w - used))
}

const sides = (left, right, w) => {
  const room = w - width(right)
  return fit(left, Math.max(0, room - 1)) + ' ' + right
}
const center = (line, w) => ' '.repeat(Math.max(0, Math.floor((w - width(line)) / 2))) + line

export function bar (theme, fraction, w, { time = 0, live = false, color } = {}) {
  useTheme(theme)
  const eighths = Math.round(Math.min(1, Math.max(0, fraction)) * w * 8)
  const full = Math.floor(eighths / 8)
  const track = bg(TRACK)
  let out = track
  for (let i = 0; i < w; i++) {
    if (i > full || (i === full && eighths % 8 === 0)) { out += ' '; continue }
    let c = color ?? gradient(theme, i / w)
    if (live) {
      // A soft highlight that sweeps along the filled part.
      const glow = Math.max(0, 1 - Math.abs(i - (time * 28) % (w + 24) + 12) / 7)
      c = mix(c, [255, 255, 255], glow * 0.55)
    }
    out += fg(c) + (i < full ? '█' : EIGHTHS[eighths % 8])
  }
  return out + RESET
}

// Filled area chart in braille: two samples per column, four levels per row.
export function graph (theme, samples, w, h) {
  useTheme(theme)
  const points = samples.slice(-w * 2)
  const padded = [...Array(w * 2 - points.length).fill(0), ...points]
  const peak = Math.max(...padded, 1)
  const heights = padded.map(v => v > 0 ? Math.max(1, Math.round(v / peak * h * 4)) : 0)
  const left = [0x40, 0x04, 0x02, 0x01]
  const right = [0x80, 0x20, 0x10, 0x08]
  return Array.from({ length: h }, (_, row) => {
    const base = (h - 1 - row) * 4
    let out = ''
    for (let x = 0; x < w; x++) {
      let dots = 0
      for (let d = 0; d < 4; d++) {
        if (heights[x * 2] > base + d) dots |= left[d]
        if (heights[x * 2 + 1] > base + d) dots |= right[d]
      }
      if (!dots && row === h - 1) out += fg(FAINT) + '⣀'
      else out += dots ? fg(gradient(theme, (h - row) / h)) + String.fromCharCode(0x2800 + dots) : ' '
    }
    return out + RESET
  })
}

// Every cell is a slice of the torrent; brightness is how much of it we have.
export function pieceMap (theme, has, count, w, h) {
  useTheme(theme)
  const cells = w * h * 2
  const level = i => {
    const from = Math.floor(i * count / cells)
    const to = Math.max(from + 1, Math.floor((i + 1) * count / cells))
    let n = 0
    for (let p = from; p < to; p++) if (has(p)) n++
    return n / (to - from)
  }
  const color = i => mix(EMPTY, gradient(theme, i % w / w), level(i))
  return Array.from({ length: h }, (_, row) => {
    let out = ''
    for (let x = 0; x < w; x++) {
      out += fg(color(row * 2 * w + x)) + bg(color((row * 2 + 1) * w + x)) + '▀'
    }
    return out + RESET
  })
}

export const LABEL = {
  metadata: 'Finding torrent details',
  choosing: 'Waiting for you to choose files',
  queued: 'Waiting in line',
  checking: 'Checking files on disk',
  downloading: 'Downloading',
  paused: 'Paused',
  done: 'Finished',
  seeding: 'Finished, sharing',
  error: 'Stopped'
}

// Joins the parts that fit, most important first.
function parts (list, w) {
  const sep = paint(FAINT, '  ·  ')
  while (list.length > 1 && width(list.join(sep)) > w) list = list.slice(0, -1)
  return list.join(sep)
}

function statusLine (ui, e, w) {
  const sep = paint(FAINT, '  ·  ')
  const d = text => paint(DIM, text)
  const amount = `${bytes(e.got)} of ${bytes(e.size)}`
  const peers = `${e.numPeers ?? 0} ${e.numPeers === 1 ? 'person' : 'people'}`
  const hint = `${bold(TEXT, 'w')} ${d('why')}`
  const spin = paint(wave(ui.theme, ui.time), SPINNER[Math.floor(ui.time * 10) % SPINNER.length])
  switch (e.status) {
    case 'metadata': return parts([`${spin} ${d(LABEL.metadata)}`, d(e.why?.short ?? peers), hint], w)
    case 'checking': return `${spin} ${d(LABEL.checking)}`
    case 'choosing': return paint(gradient(ui.theme, 0.5), LABEL.choosing) + d('  (press enter)')
    case 'downloading':
      if (!e.down && (e.eta === Infinity || !e.numPeers)) {
        return parts([`${spin} ${d(e.why?.short ?? 'Looking for people')}`, d(amount), hint], w)
      }
      return parts([
        bold(gradient(ui.theme, 0.2), `↓ ${speed(e.down)}`), d(e.eta === Infinity ? 'stalled' : `${duration(e.eta)} left`),
        d(amount), d(peers), paint(THEMES[ui.theme].up, `↑ ${speed(e.up)}`)
      ], w)
    case 'seeding': return parts([paint(GOOD, LABEL.seeding), paint(THEMES[ui.theme].up, `↑ ${speed(e.up)}`),
      d(sharedSoFar(e)), d(peers)], w)
    case 'done': return paint(GOOD, LABEL.done) + sep + d(bytes(e.size))
    case 'error': return paint(BAD, `${LABEL.error}: ${clean(e.error ?? 'unknown problem')}`)
    case 'queued': return d(inLine(ui.entries, e)) + sep + d(amount)
    default: return d(LABEL[e.status]) + sep + d(amount)
  }
}

/** Where it waits: "Next in line", "2nd in line" and so on. */
export function inLine (entries, e) {
  const n = place(entries, e)
  if (n < 1) return LABEL.queued
  if (n === 1) return 'Next in line'
  const end = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'
  return `${n}${end} in line`
}

// How far it is from the point where it stops sharing.
function sharedSoFar (e) {
  if (e.goal?.ratio) return `${bytes(e.uploaded)} of ${bytes(target(e))} shared`
  if (e.goal?.hours) return `${bytes(e.uploaded)} shared, stops in ${duration(timeLeft(e))}`
  return `${bytes(e.uploaded)} shared`
}

function card (ui, e, selected, w) {
  const edge = selected ? paint(wave(ui.theme, ui.time * 0.4), '▌') : ' '
  const inner = w - 4
  const fraction = ['done', 'seeding'].includes(e.status) ? 1 : e.size ? e.got / e.size : 0
  const percent = e.files.length ? `${Math.floor(fraction * 1000) / 10}%` : ''
  const name = truncate(clean(e.name), inner - 8)
  const color = e.status === 'error' ? BAD : ['paused', 'queued'].includes(e.status) ? QUIET : undefined
  return [
    `${edge} ${sides(selected ? bold(TEXT, name) : paint(mix(TEXT, DIM, 0.4), name), bold(selected ? TEXT : DIM, percent), inner)}`,
    `${edge} ${bar(ui.theme, fraction, inner, { time: ui.time, live: e.status === 'downloading' && e.down > 0, color })}`,
    `${edge} ${fit(statusLine(ui, e, inner), inner)}`,
    ''
  ]
}

function details (ui, e, w, h) {
  const inner = w - 4
  const lines = [paint(FAINT, '─'.repeat(inner))]
  const label = (k, v) => `${paint(DIM, pad(k, 10))}${paint(TEXT, truncate(clean(v), inner - 10))}`
  lines.push(label('Saved in', shortPath(e.dir)))
  const until = !e.share ? 'stops when finished' : !e.goal ? 'keeps sharing when finished'
    : e.goal.ratio ? `shares until ${bytes(target(e))} is uploaded` : `shares ${goalWords(e.goal)} when finished`
  lines.push(label('Sharing', `${bytes(e.uploaded)} uploaded, ${until}`))
  const map = ui.pieces(e)
  const mapRows = Math.min(4, Math.max(0, h - 8))
  if (map && mapRows) {
    lines.push('', ...pieceMap(ui.theme, map.has, map.count, inner, mapRows))
  }
  lines.push('')
  const files = e.files.filter(f => !f.padding)
  const room = Math.max(0, h - lines.length)
  const shown = files.length > room ? room - 1 : files.length
  for (const f of files.slice(0, Math.max(0, shown))) {
    const mark = f.done ? paint(GOOD, '✓') : f.selected ? paint(gradient(ui.theme, 0.4), '●') : paint(FAINT, '○')
    const name = truncate(clean(f.path), inner - 14)
    lines.push(sides(`${mark} ${paint(f.selected ? TEXT : DIM, name)}`, paint(DIM, f.selected ? bytes(f.length) : 'skipped'), inner))
  }
  if (files.length > shown && room > 0) lines.push(paint(DIM, `  and ${files.length - Math.max(0, shown)} more (f to see all)`))
  return lines.slice(0, h).map(l => `  ${l}`)
}

function box (ui, title, body, w, tight) {
  const line = (a, b, c) => paint(gradient(ui.theme, 0.5), a + b + c)
  const side = paint(gradient(ui.theme, 0.5), '│')
  const head = ` ${title} `
  return [
    paint(gradient(ui.theme, 0.5), '╭─') + gradientText(ui.theme, head) +
      paint(gradient(ui.theme, 0.5), '─'.repeat(Math.max(0, w - 3 - width(head))) + '╮'),
    ...(tight ? body : ['', ...body, '']).map(l => `${side} ${fit(l, w - 4)} ${side}`),
    line('╰', '─'.repeat(w - 2), '╯')
  ]
}

// Breaks plain text into lines of at most w columns.
function wrap (text, w) {
  const lines = ['']
  for (const word of clean(text).split(' ')) {
    const longer = lines.at(-1) ? `${lines.at(-1)} ${word}` : word
    if (width(longer) <= w) lines[lines.length - 1] = longer
    else lines.push(truncate(word, w))
  }
  return lines.filter(Boolean)
}

// What is known, for the box that explains why a download is slow.
function evidence (e, free) {
  const f = e.facts
  const rows = []
  if (['metadata', 'downloading'].includes(f.status)) {
    rows.push(['People', !f.connected
      ? f.found ? `${f.found} found, none connected` : 'nobody found yet'
      : `${f.connected} connected${f.status === 'downloading' ? `, ${f.useful} with parts you need` : ''}`])
    rows.push(['Trackers', !f.trackers
      ? 'none that work here'
      : f.answered === null ? `${f.trackers}, no answer yet` : `last answer ${duration(f.answered)} ago`])
    if (f.dht !== null) rows.push(['Helpers', `${f.dht} other computers that help to find people`])
    if (f.gaveUpPlace) rows.push(['Queue', 'the next in line may start meanwhile'])
    if (f.limit >= 0) rows.push(['Limit', `${speed(f.limit)} for all downloads together`])
  }
  if (free !== undefined && !['done', 'seeding'].includes(f.status)) {
    const problem = spaceProblem(missing(e.files.filter(file => file.selected)), free)
    rows.push(['Disk', problem ?? `${bytes(free)} free`, problem && BAD])
  }
  return rows.map(([k, v, color]) => paint(DIM, pad(k, 10)) + paint(color || TEXT, v))
}

const keys = pairs => pairs.map(([k, v]) => `${bold(TEXT, k)} ${paint(DIM, v)}`).join('   ')

// Leaves out whole keys when there is no room for all of them. The third value
// of each is its rank: the lowest ones get a place first.
function keysThatFit (list, w) {
  const chosen = new Set()
  for (const item of [...list].sort((a, b) => a[2] - b[2])) {
    chosen.add(item)
    if (width(keys(list.filter(i => chosen.has(i)))) > w) chosen.delete(item)
  }
  return keys(list.filter(i => chosen.has(i)))
}

// The keys for the bottom line that do something for this torrent.
function keysFor (e) {
  const finished = ['done', 'seeding'].includes(e.status)
  const choosing = e.status === 'choosing'
  const list = [['a', 'add', 2]]
  if (e.status !== 'done' && !choosing) list.push(['p', ['paused', 'error'].includes(e.status) ? 'resume' : 'pause', finished ? 7 : 3])
  if (['queued', 'paused'].includes(e.status)) list.push(['n', 'start now', 4])
  if (finished && e.files.some(f => f.selected && playable(f.path))) list.push(['v', 'play', 3])
  if (finished) list.push(['o', 'show', 4])
  list.push(['enter', choosing ? 'choose files' : 'details', choosing ? 3 : 5])
  if (!finished && !choosing && e.files.length) list.push(['f', 'files', 6])
  return [...list, ['r', 'remove', 6], ['/', 'filter', 8], ['l', 'limits', 9], ['?', 'help', 1], ['q', 'quit', 0]]
}

// Shows the end of a text that is too long, for where people type or read paths.
function ending (text, w) {
  let shown = clean(text)
  while (width(shown) > w) shown = shown.slice(Math.max(1, width(shown) - w))
  return shown
}

function modalBox (ui, w, h) {
  const m = ui.modal
  const bw = Math.min(w - 4, m.type === 'help' ? 72 : 84)
  const inner = bw - 4
  const tight = h < 20 // no empty lines along the edges
  const space = h - 5 - (tight ? 2 : 4) // lines for the contents
  if (m.type === 'add') {
    const cursor = Math.floor(ui.time * 2) % 2 ? paint(gradient(ui.theme, 0.3), '▏') : ' '
    const shown = ending(m.text, inner - 4)
    return box(ui, 'Add a torrent', [
      paint(DIM, 'Paste a magnet link or web address, or drop a .torrent file here.'), '',
      `${paint(gradient(ui.theme, 0.3), '›')} ${paint(TEXT, shown)}${cursor}`, '',
      m.error ? paint(BAD, truncate(clean(m.error), inner)) : m.busy ? paint(DIM, 'Reading it...') : '', '',
      keys([['enter', 'add'], ['esc', 'cancel']])
    ], bw, tight)
  }
  if (m.type === 'files') {
    const gap = tight ? [] : ['']
    const room = Math.max(1, Math.min(m.rows.length, space - (tight ? 5 : 7)))
    m.top = Math.min(Math.max(m.top ?? 0, m.index - room + 1), m.index)
    const rows = m.rows.slice(m.top, m.top + room).map((r, i) => {
      const here = m.top + i === m.index
      const mark = r.on ? paint(gradient(ui.theme, 0.3), '[x]') : paint(DIM, '[ ]')
      const name = truncate(clean(r.file.path), inner - 16)
      return sides(`${here ? bold(wave(ui.theme, ui.time * 0.5), '›') : ' '} ${mark} ${here ? bold(TEXT, name) : paint(r.on ? TEXT : DIM, name)}`,
        paint(DIM, padStart(bytes(r.file.length), 8)), inner)
    })
    const on = m.rows.filter(r => r.on)
    const size = bytes(on.reduce((n, r) => n + r.file.length, 0))
    const problem = m.error ?? (m.editing ? null : spaceProblem(missing(on.map(r => r.file)), m.free))
    return box(ui, 'Choose files', [
      bold(TEXT, truncate(clean(m.entry.name), inner)), ...gap, ...rows, ...gap,
      sides(paint(DIM, `${on.length} of ${m.rows.length} files`), bold(TEXT, size) + (m.free === undefined ? '' : paint(DIM, `, ${bytes(m.free)} free`)), inner),
      `${paint(DIM, 'Save in  ')}${m.editing
        ? paint(TEXT, ending(m.folder, inner - 11)) + (Math.floor(ui.time * 2) % 2 ? paint(gradient(ui.theme, 0.3), '▏') : ' ')
        : paint(TEXT, ending(shortPath(m.dir ?? m.entry.dir), inner - 11))}`,
      problem ? paint(BAD, truncate(clean(problem), inner)) : '',
      keys(m.editing
        ? [['enter', 'use it'], ['up/down', 'recent folders'], ['ctrl+u', 'clear'], ['esc', 'back']]
        : [['space', 'tick'], ['a', 'all or none'], ['tab', 'folder'], ['enter', 'download'], ['esc', 'later']])
    ], bw, tight)
  }
  if (m.type === 'play') {
    const gap = tight ? [] : ['']
    const room = Math.max(1, Math.min(m.rows.length, space - (tight ? 2 : 4)))
    m.top = Math.min(Math.max(m.top ?? 0, m.index - room + 1), m.index)
    return box(ui, 'Play', [
      bold(TEXT, truncate(clean(m.entry.name), inner)), ...gap,
      ...m.rows.slice(m.top, m.top + room).map(({ file }, i) => {
        const here = m.top + i === m.index
        const name = truncate(clean(file.path), inner - 10)
        const state = file.done ? paint(GOOD, 'ready') : paint(DIM, `${Math.floor((file.got ?? 0) / (file.length || 1) * 100)}%`)
        return sides(`${here ? bold(wave(ui.theme, ui.time * 0.5), '›') : ' '} ${here ? bold(TEXT, name) : paint(TEXT, name)}`, state, inner)
      }), ...gap,
      keys([['up/down', 'move'], ['enter', 'play'], ['esc', 'cancel']])
    ], bw, tight)
  }
  if (m.type === 'quit') {
    const stop = unfinished(ui.entries)
    const shared = ui.entries.filter(e => e.status === 'seeding').length
    const facts = [
      ...(stop ? wrap(`${stop} ${stop === 1 ? 'download stops' : 'downloads stop'} while the app is closed.`, inner).map(l => bold(TEXT, l)) : []),
      ...(shared ? wrap(`${shared} ${shared === 1 ? 'torrent is' : 'torrents are'} no longer shared while the app is closed.`, inner).map(l => bold(TEXT, l)) : []),
      ...(m.watching ? [bold(TEXT, 'What is playing now stops too.')] : []),
    ]
    const choices = [
      ...(stop || shared ? [keys([['b', 'keep downloading in the background']])] : []),
      keys([['q', 'quit'], ['esc', 'stay']])
    ]
    const saved = [...wrap('Progress is saved, and everything goes on when you open it again.', inner).map(l => paint(DIM, l)), '']
    const fits = facts.length + saved.length + choices.length <= space
    return box(ui, 'Quit?', [...facts, ...(fits ? saved : []), ...choices], bw, tight)
  }
  if (m.type === 'limits') {
    const cursor = Math.floor(ui.time * 2) % 2 ? paint(gradient(ui.theme, 0.3), '▏') : ' '
    const row = (i, label, value, note = '') => {
      const here = m.index === i
      return `${here ? bold(wave(ui.theme, ui.time * 0.5), '›') : ' '} ${paint(here ? TEXT : DIM, pad(label, 11))}${value}${note && paint(DIM, note)}`
    }
    const speedRow = (i, label, text) => row(i, label, (text ? bold(TEXT, text) : '') + (m.index === i ? cursor : ''), text ? '' : 'no limit')
    return box(ui, 'Speed limits', [
      paint(DIM, truncate('Empty means no limit. For all downloads.', inner)),
      speedRow(0, 'Download', m.down),
      speedRow(1, 'Upload', m.up),
      row(2, 'Slow mode', bold(m.slow ? GOOD : TEXT, m.slow ? 'on ' : 'off'), `  at most ${speed(SLOW.down)} down, ${speed(SLOW.up)} up`),
      m.error ? paint(BAD, truncate(m.error, inner)) : '',
      keys([['up/down', 'move'], ['s', 'slow mode'], ['enter', 'save'], ['esc', 'cancel']])
    ], bw, tight)
  }
  if (m.type === 'share') {
    const cursor = Math.floor(ui.time * 2) % 2 ? paint(gradient(ui.theme, 0.3), '▏') : ' '
    const row = (i, label, value) => {
      const here = m.index === i
      return `${here ? bold(wave(ui.theme, ui.time * 0.5), '›') : ' '} ${paint(here ? TEXT : DIM, pad(label, 8))}${value}`
    }
    const number = (i, field, rest) => bold(TEXT, m[field]) + (m.index === i ? cursor : '') + paint(m.index === i ? TEXT : DIM, rest)
    const seeded = m.entry.seeded > 0 ? `, ${duration(m.entry.seeded)} so far` : ''
    const hint = [
      'It stops as soon as the download is done.',
      '1x means it gives back as much as it took.',
      `Counts the time spent sharing${seeded}.`,
      'It shares until you press s again.'
    ][m.index]
    return box(ui, 'Share after it finishes', [
      bold(TEXT, truncate(clean(m.entry.name), inner)), ...(tight ? [] : ['']),
      row(0, 'No', paint(m.index === 0 ? TEXT : DIM, 'stop sharing')),
      row(1, 'Until', number(1, 'ratio', 'x uploaded')),
      row(2, 'For', number(2, 'hours', ' hours')),
      row(3, 'Always', paint(m.index === 3 ? TEXT : DIM, 'keep sharing')),
      m.error ? paint(BAD, truncate(m.error, inner)) : paint(DIM, truncate(hint, inner)),
      keys([['up/down', 'move'], ['enter', 'save'], ['esc', 'cancel']])
    ], bw, tight)
  }
  if (m.type === 'why') {
    const { title, tip } = m.entry.why
    const reason = wrap(title, inner).map(l => bold(TEXT, l))
    const advice = wrap(tip, inner).map(l => paint(GOOD, l))
    const close = keys([['any key', 'close']])
    // In a small window the reason and the advice matter more than the evidence.
    const room = space - reason.length - advice.length - 1
    const rows = evidence(m.entry, m.free).slice(0, Math.max(0, room - 3))
    const gap = room >= rows.length + 3 ? [''] : []
    return box(ui, 'Why is it slow?', [
      ...reason, ...gap, ...rows, ...(rows.length ? gap : []), ...advice, ...gap, close
    ], bw, tight)
  }
  if (m.type === 'remove') {
    const options = ['Remove from the list, keep the files', 'Remove and permanently delete the files', 'Cancel']
    return box(ui, 'Remove torrent', [
      bold(TEXT, truncate(clean(m.entry.name), inner)), '',
      ...options.map((o, i) => m.index === i ? bold(i === 1 ? BAD : TEXT, `› ${o}`) : paint(DIM, `  ${o}`)), '',
      keys([['up/down', 'move'], ['enter', 'confirm'], ['esc', 'cancel']])
    ], bw, tight)
  }
  // Give up the empty lines along the edges before anybody has to scroll.
  const close = tight || HELP.length + 2 > space
  const room = Math.min(HELP.length, h - 5 - (close ? 2 : 4) - 2)
  m.top = Math.max(0, Math.min(m.top ?? 0, HELP.length - room))
  return box(ui, 'Keys', [
    ...HELP.slice(m.top, m.top + room).map(([k, v]) => `${bold(gradient(ui.theme, 0.3), pad(k, 15))}${paint(TEXT, v)}`), '', keys([...(room < HELP.length ? [['up/down', 'see all keys']] : []), ['esc', 'close']])
  ], bw, close)
}

/** Draws the whole screen: returns exactly h lines, each w columns wide. */
export function render (ui, w, h) {
  useTheme(ui.theme)
  if (w < 50 || h < 14) {
    return Array.from({ length: h }, (_, i) => fit(i === 0 ? 'Please make the window a little bigger.' : '', w))
  }
  const entries = ui.entries
  const shown = matching(entries, ui.filter)
  const current = shown[ui.index]
  const inner = w - 4
  const down = entries.reduce((n, e) => n + e.down, 0)
  const up = entries.reduce((n, e) => n + e.up, 0)

  const { limits } = ui
  const limited = limits && (effective(limits, 'down') >= 0 || effective(limits, 'up') >= 0)
  const mark = !limited ? '' : limits.slow ? (w < 60 ? 'slow' : 'slow mode') : (w < 60 ? 'limit' : 'limited')
  const head = ['', `  ${sides(gradientText(ui.theme, '▰▰▱ TORRTOP', i => i / 11 + ui.time * 0.15),
    `${mark && paint(DIM, mark) + '   '}${bold(gradient(ui.theme, 0.2), `↓ ${speed(down)}`)}   ${paint(THEMES[ui.theme].up, `↑ ${speed(up)}`)}`, inner)}`, '']
  const foot = ['', `  ${ui.toast
    ? paint(ui.toast.bad ? BAD : GOOD, truncate(clean(ui.toast.text), inner))
    : keysThatFit(ui.typing
      ? [['enter', 'keep it', 0], ['esc', 'show all', 1], ['up/down', 'move', 2]]
      : current
      ? keysFor(current)
      : entries.length
      ? [['/', 'change filter', 2], ['esc', 'show all', 1], ['a', 'add', 3], ['q', 'quit', 0]]
      : [['a', 'add', 0], ['t', 'colours', 3], ['?', 'help', 2], ['q', 'quit', 1]], inner)}`]
  const room = h - head.length - foot.length
  let body = []

  if (ui.filter || ui.typing) {
    const cursor = ui.typing ? Math.floor(ui.time * 2) % 2 ? paint(gradient(ui.theme, 0.3), '▏') : ' ' : ''
    const count = paint(DIM, `${shown.length} of ${entries.length}${ui.typing ? '' : '   esc show all'}`)
    head[2] = `  ${sides(`${paint(DIM, 'Filter  ')}${bold(TEXT, ending(ui.filter ?? '', inner - width(count) - 12))}${cursor}`, count, inner)}`
    if (room >= 18) body.push('')
  }
  if (entries.length && !shown.length) {
    body.push('', center(paint(DIM, 'Nothing in your list has that name'), w))
  } else if (!entries.length) {
    const art = w >= 70
      ? LOGO.map((l, y) => center(gradientText(ui.theme, l, x => x / 45 + y / 12 - ui.time * 0.35), w))
      : [center(gradientText(ui.theme, 'T O R R T O P', i => i / 13 - ui.time * 0.35), w)]
    const block = [...art, '', center(paint(TEXT, 'Paste a magnet link, or drop a .torrent file here'), w), '',
      center(paint(DIM, truncate(`Files are saved in ${clean(shortPath(ui.dir))}`, inner)), w)]
    body = [...Array(Math.max(0, Math.floor((room - block.length) / 2))).fill(''), ...block]
  } else {
    // With details open, a standard window only has room for the chosen torrent.
    const tall = room >= 30
    if (ui.details ? tall : room >= 18) {
      const gh = tall ? 6 : 4
      body.push(...graph(ui.theme, ui.history, inner, gh).map(l => `  ${l}`))
      const peak = Math.max(0, ...ui.history.slice(-inner * 2))
      body.push(`  ${sides('', paint(DIM, `peak ${speed(peak)}`), inner)}`, '')
    }
    const left = room - body.length
    const detailRows = ui.details ? Math.max(1, left - Math.min(shown.length, tall ? 2 : 1) * 4) : 0
    const fitCards = Math.max(1, Math.floor((left - detailRows + 1) / 4))
    ui.top = Math.max(0, Math.min(Math.max(ui.top, ui.index - fitCards + 1), ui.index, shown.length - fitCards))
    const cards = shown.slice(ui.top, ui.top + fitCards).flatMap((e, i) => card(ui, e, ui.top + i === ui.index, w))
    body.push(...cards)
    const hidden = shown.length - ui.top - fitCards
    if (ui.details) body.push(...details(ui, current, w, room - body.length))
    else if (hidden > 0 && body.length) body[body.length - 1] = `  ${paint(DIM, `${hidden} more below${ui.filter ? '' : ', / to filter'}`)}`
  }
  body = body.slice(0, room)
  while (body.length < room) body.push('')

  if (ui.modal) {
    const lines = modalBox(ui, w, h)
    const at = Math.max(0, Math.floor((room - lines.length) / 2))
    if (entries.length) body = body.map(() => '')
    else body = body.map((l, i) => i >= at - 1 && i <= at + lines.length ? '' : l)
    lines.forEach((l, i) => { if (at + i < room) body[at + i] = center(l, w) })
  }
  return [...head, ...body, ...foot].slice(0, h).map(l => fit(l, w))
}
