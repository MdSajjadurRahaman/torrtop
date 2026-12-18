// Only one copy may use the list at a time. The lock file names that copy.
import fs from 'node:fs'
import { isRunning } from './system.js'

const read = lock => { try { return fs.readFileSync(lock, 'utf8') } catch { return null } }

/** The other copy that is running: { pid, background }, or null. */
export function holder (lock) {
  const text = read(lock)
  const pid = parseInt(text, 10)
  if (!pid || pid === process.pid) return null
  // The number may have been reused by another program since a crash.
  return isRunning(pid, /torrtop|torrent|cli\.js/) ? { pid, background: text.endsWith(' background') } : null
}

/**
 * Takes the lock. Returns null when another copy has it. `unclean` tells that
 * the last copy left it behind: after a crash, a kill or a power cut.
 */
export function take (lock, { background = false } = {}) {
  let unclean = false
  for (let tries = 0; tries < 3; tries++) {
    try {
      // "wx" fails when the file is there, so two copies cannot both get it.
      fs.writeFileSync(lock, `${process.pid}${background ? ' background' : ''}`, { flag: 'wx' })
      return { unclean }
    } catch (err) { if (err.code !== 'EEXIST') throw err }
    // Empty: another copy may be writing its number at this moment.
    if (read(lock) === '') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)
    if (holder(lock)) return null
    fs.rmSync(lock, { force: true })
    unclean = true
  }
  return null
}

export function release (lock) {
  if (parseInt(read(lock), 10) === process.pid) fs.rmSync(lock, { force: true })
}
