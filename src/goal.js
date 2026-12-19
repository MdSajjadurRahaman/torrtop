// When sharing stops after a download finishes: when it has uploaded a number
// of times what it downloaded ({ ratio }), or after a number of hours ({ hours }).
// null means it keeps sharing until somebody stops it.

export const GOAL_ADVICE = 'Type a goal such as 1x (upload as much as you downloaded) or 24h (share for 24 hours)'

const number = n => Number.isFinite(n) && n > 0 && n <= 1e6

/** Whether a goal, maybe from a saved list, can be used. */
export function validGoal (goal) {
  if (!goal || typeof goal !== 'object') return false
  const keys = Object.keys(goal)
  return keys.length === 1 && ['ratio', 'hours'].includes(keys[0]) && number(goal[keys[0]])
}

/** Reads "1x", "2.5x", "24h" or "2d". Returns null when it is not usable. */
export function readGoal (text) {
  const m = /^(\d+(?:\.\d+)?)\s*([xhd])$/i.exec(String(text).trim())
  if (!m) return null
  const n = Number(m[1])
  const goal = m[2].toLowerCase() === 'x' ? { ratio: n } : { hours: m[2].toLowerCase() === 'd' ? n * 24 : n }
  return validGoal(goal) ? goal : null
}

const short = n => String(Number(n.toPrecision(4)))

/** The other way round: { ratio: 1 } becomes "1x". */
export function goalText (goal) {
  if (!goal) return ''
  return goal.ratio ? `${short(goal.ratio)}x` : `${short(goal.hours)}h`
}

/** The goal in words, to follow "shares" or "will share". */
export function goalWords (goal) {
  if (!goal) return 'until you stop it'
  if (goal.ratio === 1) return 'until it has uploaded as much as it downloaded'
  if (goal.ratio) return `until it has uploaded ${short(goal.ratio)} times what it downloaded`
  return `for ${short(goal.hours)} ${goal.hours === 1 ? 'hour' : 'hours'}`
}

/** How many bytes it uploads before a ratio goal is met. */
export const target = entry => Math.ceil(entry.goal.ratio * entry.size)

/** Seconds of sharing left before an hours goal is met. */
export const timeLeft = entry => Math.max(0, entry.goal.hours * 3600 - (entry.seeded ?? 0))

/** Whether it has shared enough. Without a goal it never has. */
export function goalMet (entry) {
  const { goal } = entry
  if (!goal) return false
  if (goal.ratio) return (entry.uploaded ?? 0) >= target(entry)
  return timeLeft(entry) <= 0
}
