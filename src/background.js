// Downloading without a window. This is a second process that takes over the
// list when the window closes, and gives it back when one opens.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { unfinished } from './format.js'
import { receive, send } from './inbox.js'
import { holder } from './lock.js'

const stopFile = home => path.join(home, 'stop')
export const sessionFile = home => path.join(home, 'session.json')
export const logFile = home => path.join(home, 'background.log')
/** Whether there is anything to do while nobody is watching. */
export const working = entries => unfinished(entries) > 0 || entries.some(e => e.status === 'seeding')

/** Runs until everything is done or somebody asks it to stop. */
export async function work (engine, { home, inbox, signal }) {
  const log = text => console.log(`${new Date().toISOString()} ${text}`)
  engine.takeAll = true // nobody is here to choose files
  engine.on('warning', log)
  engine.on('finished', e => log(`Finished: ${e.name}`))
  engine.start()
  const messages = [] // what has not been added yet
  let ended = false
  const add = async () => {
    messages.push(...receive(inbox).map(m => ({ items: [m.items].flat(), options: { ...m.options, all: true } })))
    for (const { items, options } of messages) {
      while (items.length) {
        const problem = await engine.add(items[0], options).then(() => null, err => err.message)
        if (ended) return
        if (problem) log(`Not added: ${problem}`)
        items.shift()
      }
    }
    messages.length = 0
  }
  let adding
  const look = () => { adding ??= add().finally(() => { adding = null }) }
  look()
  while (!signal.aborted && !fs.existsSync(stopFile(home))) {
    await sleep(500, undefined, { signal }).catch(() => {})
    if (!adding && !working(engine.entries)) break
    look()
  }
  // A slow web address can still be on its way. The next copy adds the rest.
  ended = true
  for (const { items, options } of messages) if (items.length) send(inbox, { items, ...options })
}

/**
 * What a window works with: options given now win, then those of the background
 * copy that it takes over from (its session.json, or null), then the usual ones.
 */
export function carryOn (before, given, usual) {
  const ok = { dir: typeof before?.dir === 'string', max: Number.isInteger(before?.max) && before.max > 0, share: typeof before?.share === 'boolean' }
  const pick = key => given[key] ?? (ok[key] ? before[key] : usual[key])
  return { dir: pick('dir'), max: pick('max'), share: pick('share'), limits: before?.limits }
}

/** Starts that second process and waits until it has the list. Throws when it cannot start. */
export async function start ({ cli, home, lock, session }) {
  // Meant for an earlier copy. The new one must not do this: by the time it
  // has loaded, somebody may have asked it to stop.
  fs.rmSync(stopFile(home), { force: true })
  const log = fs.openSync(logFile(home), 'w', 0o600)
  let child
  let ended = null
  try {
    child = spawn(process.execPath, [cli, '--background'], {
      detached: true,
      windowsHide: true,
      cwd: home,
      stdio: ['ignore', log, log],
      env: { ...process.env, TORRENT_HOME: home, TORRENT_SESSION: JSON.stringify(session) }
    })
  } finally { fs.closeSync(log) }
  child.on('error', () => { ended = 1 }).on('exit', code => { ended = code ?? 1 })
  for (let tries = 0; tries < 300 && ended === null; tries++) {
    try { if (fs.readFileSync(lock, 'utf8') === `${child.pid} background`) return child.unref() } catch {}
    await sleep(50)
  }
  // Something small can be finished already.
  if (ended !== 0) throw new Error(`Could not go on in the background. The reason may be in ${logFile(home)}`)
}

/** Asks the background copy to save and stop. Returns false when it does not answer. */
export async function stop ({ home, lock }) {
  fs.writeFileSync(stopFile(home), '')
  for (let tries = 0; tries < 200; tries++) {
    // Asking the system about a process is slow, so do that only now and then.
    if (!fs.existsSync(lock) || (tries % 20 === 19 && !holder(lock))) return true
    await sleep(100)
  }
  return false
}

/** Hands over links. Returns false when that copy stopped before it read them. */
export async function handOver (message, { inbox, lock }) {
  const file = send(inbox, message)
  for (let tries = 1; fs.existsSync(file); tries++) {
    if (!fs.existsSync(lock) || (tries % 20 === 0 && !holder(lock))) {
      if (!fs.existsSync(file)) return true
      fs.rmSync(file, { force: true })
      return false
    }
    await sleep(100)
  }
  return true
}
