// Colour helpers. Each theme is a gradient plus a few fixed tones. Themes marked
// light are for terminals with a light background, and use darker colours.
export const THEMES = {
  aurora: { stops: [[64, 224, 208], [88, 166, 255], [188, 108, 255]], up: [255, 170, 110] },
  sunset: { stops: [[255, 206, 84], [255, 121, 98], [214, 70, 160]], up: [120, 200, 255] },
  matrix: { stops: [[20, 140, 70], [60, 220, 110], [190, 255, 170]], up: [240, 220, 110] },
  ocean: { stops: [[30, 110, 220], [40, 180, 230], [170, 245, 235]], up: [255, 150, 160] },
  candy: { stops: [[255, 135, 190], [200, 150, 255], [130, 230, 210]], up: [255, 210, 120] },
  mono: { stops: [[120, 120, 128], [185, 185, 192], [245, 245, 250]], up: [160, 160, 168] },
  dawn: { light: true, stops: [[0, 120, 130], [30, 90, 200], [140, 50, 170]], up: [190, 80, 20] },
  paper: { light: true, stops: [[40, 44, 56], [80, 85, 100], [120, 124, 138]], up: [120, 90, 50] }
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

// The tones that do not change with the gradient: text, separators, the empty
// part of bars and maps, paused bars, problems and good news.
const DARK = {
  TEXT: [226, 230, 240], DIM: [134, 142, 160], FAINT: [62, 68, 84], BAD: [255, 105, 105], GOOD: [110, 225, 150],
  TRACK: [38, 42, 54], EMPTY: [34, 38, 50], QUIET: [96, 104, 122]
}
const LIGHT = {
  TEXT: [30, 34, 46], DIM: [96, 102, 118], FAINT: [196, 200, 210], BAD: [196, 30, 40], GOOD: [20, 125, 65],
  TRACK: [224, 227, 234], EMPTY: [232, 234, 240], QUIET: [150, 156, 170]
}

// Every part of the screen uses these, so the theme sets them once per frame
// instead of passing them through every function that draws.
export let { TEXT, DIM, FAINT, BAD, GOOD, TRACK, EMPTY, QUIET } = DARK
export function useTheme (theme) {
  ({ TEXT, DIM, FAINT, BAD, GOOD, TRACK, EMPTY, QUIET } = THEMES[theme]?.light ? LIGHT : DARK)
}

// Some terminals say their colours in COLORFGBG, such as "0;15": text, then
// background, as one of the 16 basic colours. 7 and 9 to 15 are the light ones.
// Others, like Terminal on macOS, do not say, so t still gets to every theme.
export function lightBackground (env = process.env) {
  const background = Number((env.COLORFGBG ?? '').split(';').at(-1))
  return background === 7 || (background >= 9 && background <= 15)
}

export const firstTheme = (env = process.env) => lightBackground(env) ? 'dawn' : THEME_NAMES[0]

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
