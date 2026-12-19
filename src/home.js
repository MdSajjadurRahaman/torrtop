// Where the list, progress and settings are kept.
import fs from 'node:fs'
import path from 'node:path'
import { holder } from './lock.js'

/**
 * A setting from the environment, such as TORRTOP_HOME. The older names that
 * start with TORRENT_ still work. Empty counts as not set.
 */
export const fromEnv = (name, env = process.env) => env[`TORRTOP_${name}`] || env[`TORRENT_${name}`] || undefined

/**
 * The folder below `user`. The app was called torrent-tui before, so a folder
 * with that name moves along. Throws while a copy of that version still uses it.
 */
export function dataFolder (user) {
  const now = path.join(user, '.torrtop')
  const before = path.join(user, '.torrent-tui')
  if (fs.existsSync(now) || !fs.existsSync(before)) return now
  if (holder(path.join(before, 'lock'))) {
    throw new Error('The older version of this app, torrent-tui, is still running. Quit it first, so your list can move to torrtop.')
  }
  fs.renameSync(before, now)
  return now
}
