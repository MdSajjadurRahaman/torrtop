// Lets a video or music player on this computer read a file that is still
// downloading. WebTorrent has a server for this too, but that one listens on
// the whole network and answers any website.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { mediaType } from './player.js'

const CHUNK = 256 * 1024
const AHEAD = 8e6 // bytes to ask for before anything else

export class Media {
  constructor (engine) {
    this.engine = engine
    this.files = new Map() // secret part of the address -> { entry, index }
    this.open = 0 // players that are reading right now
  }

  async address (entry, index) {
    this.server ??= await this.listen()
    let secret = [...this.files].find(([, f]) => f.entry === entry && f.index === index)?.[0]
    if (!secret) {
      secret = randomBytes(18).toString('base64url')
      this.files.set(secret, { entry, index })
    }
    // The name is only there for the title in the player.
    const name = entry.files[index].path.split(/[\\/]/).at(-1)
    return `http://127.0.0.1:${this.server.address().port}/${secret}/${encodeURIComponent(name)}`
  }

  listen () {
    return this.starting ??= new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.answer(req, res))
      server.once('error', err => { this.starting = null; reject(err) })
      server.listen(0, '127.0.0.1', () => resolve(server))
    })
  }

  async answer (req, res) {
    const file = this.files.get(req.url.split('/')[1])
    if (!file) return res.writeHead(404).end()
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405, { allow: 'GET, HEAD' }).end()
    const { length, path: name } = file.entry.files[file.index]
    const range = parseRange(req.headers.range, length)
    if (range === null) return res.writeHead(416, { 'content-range': `bytes */${length}` }).end()
    const { start, end } = range ?? { start: 0, end: length - 1 }
    res.writeHead(range ? 206 : 200, {
      'accept-ranges': 'bytes',
      'content-type': mediaType(name),
      'content-length': end - start + 1,
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin',
      ...(range && { 'content-range': `bytes ${start}-${end}/${length}` })
    })
    if (req.method === 'HEAD' || end < start) return res.end()
    res.flushHeaders() // the first part can take a while
    const gone = new AbortController()
    res.on('close', () => gone.abort())
    this.open++
    try {
      await pipeline(Readable.from(this.read(file, start, end, gone.signal), { objectMode: false }), res)
    } catch { res.destroy() } finally { this.open-- }
  }

  // Finished parts come from the disk, so this also goes on when the download
  // is paused or done and has no connections any more.
  async * read ({ entry, index }, start, end, signal) {
    const wanted = new Wanted()
    let disk
    try {
      const before = entry.files.slice(0, index).reduce((n, f) => n + f.length, 0)
      for (let at = start; at <= end;) {
        let size = Math.min(CHUNK, end - at + 1)
        while (!entry.files[index].done) {
          if (this.closed || entry.status === 'error' || !this.engine.entries.includes(entry)) throw new Error('This file is no longer available')
          const t = entry.torrent
          if (t?.ready && !t.destroyed) {
            const piece = Math.floor((before + at) / t.pieceLength)
            wanted.from(t, piece, Math.floor((before + end) / t.pieceLength))
            if (t.bitfield.get(piece)) {
              size = Math.min(size, (piece + 1) * t.pieceLength - before - at)
              break
            }
          }
          await sleep(50, undefined, { signal })
        }
        disk ??= await fs.promises.open(this.engine.diskPaths(entry)[index])
        const { bytesRead, buffer } = await disk.read(Buffer.allocUnsafe(size), 0, size, at)
        if (!bytesRead) throw new Error('This file is no longer complete')
        at += bytesRead
        yield buffer.subarray(0, bytesRead)
      }
    } finally {
      wanted.clear()
      await disk?.close()
    }
  }

  close () {
    this.closed = true
    this.server?.close()
    this.server?.closeAllConnections()
  }
}

// Asks for the next parts in order, before all others. Only while somebody is
// reading: in general, everyone is better off when rare parts go first.
class Wanted {
  list = []

  from (t, first, last) {
    if (t === this.t && first === this.first) return
    this.clear()
    this.t = t
    this.first = first
    const count = Math.max(2, Math.min(32, Math.ceil(AHEAD / t.pieceLength)))
    for (let i = 0; i < count && first + i <= last; i++) {
      const piece = first + i
      if (t.bitfield.get(piece)) continue
      // The public select() would merge these with the files that were chosen.
      t._select(piece, piece, count - i, null, true)
      this.list.push(piece)
    }
    if (this.list.length) t.critical(this.list[0], Math.min(this.list[0] + 1, last))
  }

  clear () {
    if (this.t && !this.t.destroyed) for (const piece of this.list) this.t._deselect(piece, piece, true)
    this.list = []
  }
}

// Undefined: send everything. Null: that part does not exist.
function parseRange (header, length) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '')
  if (!m || (!m[1] && !m[2])) return undefined
  const start = m[1] ? Number(m[1]) : Math.max(0, length - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(Number(m[2]), length - 1) : length - 1
  return start > end || start >= length ? null : { start, end }
}
