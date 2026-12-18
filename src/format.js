const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

export function bytes (n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  let i = 0
  while (n >= 999.5 && i < UNITS.length - 1) { n /= 1000; i++ }
  return `${i === 0 ? Math.round(n) : n.toFixed(n < 10 ? 2 : n < 100 ? 1 : 0)} ${UNITS[i]}`
}

export const speed = n => `${bytes(n)}/s`

export function duration (seconds) {
  if (!Number.isFinite(seconds)) return '--'
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`
  return `${Math.floor(s / 86400)}d ${Math.floor(s % 86400 / 3600)}h`
}

/** Downloads that stand still while the app is closed. */
export const unfinished = entries => entries.filter(e => ['metadata', 'queued', 'checking', 'downloading'].includes(e.status)).length

/** The entries with all these words in their name, in any order. */
export function matching (entries, text = '') {
  // Letters with accents can be written in two ways.
  const plain = t => clean(t).normalize('NFC').toLowerCase()
  const words = plain(text).split(' ').filter(Boolean)
  return words.length ? entries.filter(e => words.every(word => plain(e.name).includes(word))) : entries
}

/** Bytes that these files still need on disk. */
export const missing = files => files.reduce((n, f) => n + (f.done ? 0 : Math.max(0, f.length - (f.got ?? 0))), 0)

/** Says that a download does not fit, or nothing when it does or when that is unknown. */
export function spaceProblem (need, free, name) {
  if (free === undefined || need <= free) return null
  return `Not enough space${name ? ` for ${name}` : ''}: needs ${bytes(need)}, ${bytes(free)} free`
}

// Parses "500k", "5M", "1.5MB" into bytes per second.
export function parseSize (text) {
  const m = /^(\d+(?:\.\d+)?)\s*([kmg]?)b?(?:\/s)?$/i.exec(String(text).trim())
  if (!m) return null
  return Math.round(Number(m[1]) * { '': 1, k: 1e3, m: 1e6, g: 1e9 }[m[2].toLowerCase()])
}

// Colours, cursor movement, window titles. Node has a function for this, but in
// Node 22 it can also remove the letter that follows.
const CODES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[0-Z\\^-~])/g
const stripCodes = text => text.replace(CODES, '')

// Torrent names come from strangers: drop anything that could drive the
// terminal (escape sequences, control characters, text direction overrides).
export function clean (text) {
  return stripCodes(String(text))
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
}

const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}|[\u{20000}-\u{3fffd}]/u
const segmenter = new Intl.Segmenter()

function charWidth (g) {
  if (/^\p{M}+$/u.test(g)) return 0
  return WIDE.test(g) || g.includes('\ufe0f') ? 2 : 1
}

export function width (text) {
  const plain = stripCodes(text)
  if (/^[\x20-\x7e\u2500-\u259f\u2800-\u28ff]*$/.test(plain)) return plain.length
  let w = 0
  for (const { segment } of segmenter.segment(plain)) w += charWidth(segment)
  return w
}

// Truncates plain (uncoloured) text to a number of columns.
export function truncate (text, max) {
  if (max <= 0) return ''
  if (width(text) <= max) return text
  let out = ''
  let w = 0
  for (const { segment } of segmenter.segment(text)) {
    const cw = charWidth(segment)
    if (w + cw > max - 1) break
    out += segment
    w += cw
  }
  return out + '\u2026'
}

export const pad = (text, w) => text + ' '.repeat(Math.max(0, w - width(text)))
export const padStart = (text, w) => ' '.repeat(Math.max(0, w - width(text))) + text
