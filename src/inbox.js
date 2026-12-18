// How one "torrent" command hands links to the copy that is already running.
import fs from 'node:fs'
import path from 'node:path'

let count = 0

/** Leaves { items, ...options } for the other copy. Returns the file, which is gone once it was read. */
export function send (inbox, message) {
  const name = path.join(inbox, `${Date.now()}-${process.pid}-${count++}`)
  fs.writeFileSync(`${name}.tmp`, JSON.stringify(message))
  fs.renameSync(`${name}.tmp`, `${name}.txt`)
  return `${name}.txt`
}

const arrived = inbox => { try { return fs.readdirSync(inbox).filter(n => n.endsWith('.txt')) } catch { return [] } }

/** Whether links wait there for a copy to start. */
export const waiting = inbox => arrived(inbox).length > 0

/** Takes out everything that has arrived: a list of { items, options }. */
export function receive (inbox) {
  const messages = []
  for (const name of arrived(inbox)) {
    const file = path.join(inbox, name)
    try {
      const text = fs.readFileSync(file, 'utf8')
      fs.rmSync(file)
      let message
      try { message = JSON.parse(text) } catch {}
      if (!Array.isArray(message?.items)) message = { items: text } // plain lines, as older versions sent
      const { items, ...options } = message
      messages.push({ items, options })
    } catch {}
  }
  return messages
}
