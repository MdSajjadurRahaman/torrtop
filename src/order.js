// The order of the list is the order of the line: the first one waiting starts first.

/** The ones that wait for a download or work on one. */
export const LINE = ['metadata', 'queued', 'checking', 'downloading']

/**
 * The list with `entry` moved up (by < 0) or down, past `by` of the ones in
 * `among`, which is what the filter shows. The ones it hides keep their order.
 * Returns null when it cannot move further.
 */
export function moved (list, entry, by, among = list) {
  const at = among.indexOf(entry)
  if (at < 0 || !list.includes(entry) || !by) return null
  const to = Math.max(0, Math.min(among.length - 1, at + by))
  if (to === at) return null
  const rest = list.filter(e => e !== entry)
  rest.splice(rest.indexOf(among[to]) + (by > 0 ? 1 : 0), 0, entry)
  return rest
}

/** The list with `entry` ahead of the first one that waits or works, unless it is ahead already. */
export function ahead (list, entry) {
  const first = list.find(e => e !== entry && LINE.includes(e.status))
  if (!first || list.indexOf(first) > list.indexOf(entry)) return list
  const rest = list.filter(e => e !== entry)
  rest.splice(rest.indexOf(first), 0, entry)
  return rest
}

/** Where it waits to start, from 1; 0 when it is not waiting. */
export function place (list, entry) {
  return entry.status === 'queued' ? list.filter(e => e.status === 'queued').indexOf(entry) + 1 : 0
}
