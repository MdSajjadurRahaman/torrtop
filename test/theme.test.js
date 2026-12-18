import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as theme from '../src/theme.js'

const { THEMES, THEME_NAMES, firstTheme, lightBackground, useTheme } = theme

// How far apart two colours are for the eye, from 1 to 21 (the WCAG formula).
function contrast (a, b) {
  const lum = rgb => rgb.map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    .reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0)
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
// Typical backgrounds: a dark terminal is rarely pure black, a light one is white.
const BACKGROUND = { dark: [30, 30, 36], light: [255, 255, 255] }

test('every theme can be read on the background it is made for', () => {
  for (const name of THEME_NAMES) {
    const back = BACKGROUND[THEMES[name].light ? 'light' : 'dark']
    useTheme(name)
    assert.ok(contrast(theme.TEXT, back) >= 7, `${name}: text`)
    for (const tone of ['DIM', 'BAD', 'GOOD']) assert.ok(contrast(theme[tone], back) >= 4.5, `${name}: ${tone}`)
    for (const rgb of [...THEMES[name].stops, THEMES[name].up]) assert.ok(contrast(rgb, back) >= 3, `${name}: ${rgb}`)
  }
  useTheme(THEME_NAMES[0])
})

test('there are themes for both kinds of background', () => {
  assert.ok(THEME_NAMES.filter(n => THEMES[n].light).length >= 1)
  assert.ok(!THEMES[THEME_NAMES[0]].light, 'the first theme stays the one most people see')
})

test('a light background is found when the terminal says so', () => {
  for (const value of ['0;15', '0;7', '0;default;15', '8;11']) assert.ok(lightBackground({ COLORFGBG: value }), value)
  for (const value of [undefined, '', '15;0', '7;8', '15;default', 'default;default']) assert.ok(!lightBackground({ COLORFGBG: value }), value)
})

test('a light background starts with a light theme', () => {
  assert.ok(THEMES[firstTheme({ COLORFGBG: '0;15' })].light)
  assert.equal(firstTheme({}), THEME_NAMES[0])
  assert.equal(firstTheme({ COLORFGBG: '15;0' }), THEME_NAMES[0])
})
