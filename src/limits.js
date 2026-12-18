// Speed limits in bytes per second. -1 means no limit. They count for all
// downloads together, because WebTorrent has no limit for a single one.
import { parseSize } from './format.js'

export const SLOW = { down: 500e3, up: 100e3 }
// Lower limits are almost always a forgotten letter ("5" for "5M"), and an
// upload limit near zero also holds up downloads, which need to send requests.
export const LEAST = 10e3
export const ADVICE = 'Type a speed such as 5M or 500k (at least 10k)'

/** The limit that counts right now for 'down' or 'up'. */
export function effective (limits, way) {
  const own = limits[way]
  if (!limits.slow) return own
  return own < 0 ? SLOW[way] : Math.min(own, SLOW[way])
}

/** The limits from the last time. Those given when starting, such as --down, win. */
export function savedLimits (saved, given) {
  const limits = { slow: saved?.slow === true && !given.length }
  for (const way of ['down', 'up']) if (!given.includes(way) && saved?.[way] >= LEAST) limits[way] = saved[way]
  return limits
}

/** Reads what a person typed: nothing means no limit. Returns null when it is not usable. */
export function readLimit (text) {
  if (!text.trim()) return -1
  const n = parseSize(text)
  return n >= LEAST ? n : null
}

/** The other way round: 5000000 becomes "5M". */
export function limitText (n) {
  if (n < 0) return ''
  for (const [unit, size] of [['G', 1e9], ['M', 1e6], ['k', 1e3]]) if (n >= size) return `${n / size}${unit}`
  return String(n)
}
