// Tells people about finished downloads while they look at something else.
import { clean, truncate } from './format.js'

const BELL = '\x07'
export const TITLE = { save: '\x1b[22;2t', restore: '\x1b]2;\x07\x1b[23;2t' }

/**
 * The bell, plus a desktop notification in terminals known to show one. The
 * others might print the text in the middle of the screen. tmux keeps these
 * codes to itself.
 */
export function notification (text, env = process.env) {
  const line = truncate(clean(text), 100)
  if (env.TMUX) return BELL
  if (env.TERM === 'xterm-kitty') return `${BELL}\x1b]99;i=torrent:e=1;${Buffer.from(line).toString('base64')}\x1b\\`
  if (['iTerm.app', 'ghostty', 'WezTerm'].includes(env.TERM_PROGRAM)) return `${BELL}\x1b]9;${line}\x1b\\`
  return BELL
}

/** The window title. It has no names in it, because others may see it. */
export function title (entries, finished) {
  const busy = entries.filter(e => e.status === 'downloading')
  const sum = key => busy.reduce((n, e) => n + e[key], 0)
  const percent = `${Math.floor(sum('got') / (sum('size') || 1) * 100)}%`
  const downloading = `${busy.length} downloading`
  if (finished) return `${finished} finished${busy.length ? `, ${downloading} (${percent})` : ''}`
  return busy.length ? `${percent}, ${downloading}` : 'Torrent'
}
