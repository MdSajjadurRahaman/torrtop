// Colour helpers. Each theme is a gradient plus a few fixed tones.
export const THEMES = {
  aurora: { stops: [[64, 224, 208], [88, 166, 255], [188, 108, 255]], up: [255, 170, 110] },
  sunset: { stops: [[255, 206, 84], [255, 121, 98], [214, 70, 160]], up: [120, 200, 255] },
  matrix: { stops: [[20, 140, 70], [60, 220, 110], [190, 255, 170]], up: [240, 220, 110] },
  ocean: { stops: [[30, 110, 220], [40, 180, 230], [170, 245, 235]], up: [255, 150, 160] },
  mono: { stops: [[120, 120, 128], [185, 185, 192], [245, 245, 250]], up: [160, 160, 168] }
}
export const THEME_NAMES = Object.keys(THEMES)

// Terminals on Windows 10 and later show all colours but do not say so.
const full = process.platform === 'win32' || /truecolor|24bit/i.test(process.env.COLORTERM ?? '')
const depth = process.env.NO_COLOR ? 0 : full ? 24 : 8

function code (rgb, layer) {
  if (!depth) return ''
  const [r, g, b] = rgb.map(Math.round)
  if (depth === 24) return `\x1b[${layer};2;${r};${g};${b}m`
  const spread = Math.max(r, g, b) - Math.min(r, g, b)
  const n = spread < 12
    ? (r < 8 ? 16 : r > 246 ? 231 : 232 + Math.min(23, Math.round((r - 8) / 10)))
    : 16 + 36 * Math.round(r / 255 * 5) + 6 * Math.round(g / 255 * 5) + Math.round(b / 255 * 5)
  return `\x1b[${layer};5;${n}m`
}

export const RESET = '\x1b[0m'
export const fg = rgb => code(rgb, 38)
export const bg = rgb => code(rgb, 48)
export const paint = (rgb, text) => fg(rgb) + text + RESET
export const bold = (rgb, text) => '\x1b[1m' + fg(rgb) + text + RESET
export const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)

export const TEXT = [226, 230, 240]
export const DIM = [134, 142, 160]
export const FAINT = [62, 68, 84]
export const BAD = [255, 105, 105]
export const GOOD = [110, 225, 150]

export function gradient (theme, t) {
  const { stops } = THEMES[theme]
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1)
  const i = Math.min(stops.length - 2, Math.floor(x))
  return mix(stops[i], stops[i + 1], x - i)
}

// Runs back and forth along the gradient, for things that shimmer.
export function wave (theme, t) {
  const x = ((t % 2) + 2) % 2
  return gradient(theme, x > 1 ? 2 - x : x)
}

export function gradientText (theme, text, at = i => i / text.length) {
  let out = '\x1b[1m'
  for (let i = 0; i < text.length; i++) out += text[i] === ' ' ? ' ' : fg(wave(theme, at(i))) + text[i]
  return out + RESET
}
