import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import WebTorrent from 'webtorrent'
import parseTorrent, { toTorrentFile } from 'parse-torrent'
import FSChunkStore from 'fs-chunk-store'
import { missing, spaceProblem } from './format.js'
import { goalMet, validGoal } from './goal.js'
import { effective } from './limits.js'
import { Media } from './media.js'
import { guardUdp, publicTrackers } from './network.js'
import { ahead, moved } from './order.js'
import { quarantine } from './quarantine.js'
import { expandHome, freeSpace, inside, safePath, windows, writeAtomic } from './system.js'
import { explain } from './why.js'

guardUdp()

const MAX_TORRENT_FILE = 50e6
const MOST = 20 // downloads that may be open at once, including those that stand still
export const STARTED = 'This download has already started, so its folder stays the same'
const isPadding = p => /(^|[\\/])\.pad[\\/]/.test(p) || /_____padding_file_/.test(p)

// Saves files under names that this system accepts.
class Store extends FSChunkStore {
  constructor (chunkLength, opts) {
    super(chunkLength, { ...opts, files: opts.files.map(f => ({ ...f, path: safePath(f.path) })) })
  }
}

// Turns what a person types, pastes or drags in into something readable:
// quotes and the backslash escapes that Terminal adds to dropped files go away.
export function normalizeInput (text) {
  let s = String(text).trim()
  if (/^(['"]).*\1$/s.test(s)) s = s.slice(1, -1)
  if (/^(magnet:|https?:)/i.test(s)) return s
  if (/^file:\/\//i.test(s)) {
    try { return fileURLToPath(s) } catch { throw new Error('That file address cannot be used here') }
  }
  if (!windows && !fs.existsSync(s)) s = s.replace(/\\(.)/g, '$1')
  return expandHome(s)
}

/** Reads a link or .torrent file. Throws an error that says in plain words what is wrong. */
export async function load (text) {
  const input = normalizeInput(text)
  if (!input) throw new Error('Nothing to add')
  if (/^magnet:/i.test(input)) {
    try { return { parsed: await parseTorrent(input), magnet: input } } catch {
      throw new Error('That magnet link is not valid')
    }
  }
  let buf
  if (/^https?:/i.test(input)) {
    let res
    try { res = await fetch(input, { signal: AbortSignal.timeout(30_000) }) } catch (err) {
      throw new Error(`Could not reach that address (${err.cause?.code ?? err.name})`)
    }
    if (!res.ok) throw new Error(`The server answered ${res.status} for that link`)
    const chunks = []
    let size = 0
    for await (const chunk of res.body) {
      size += chunk.length
      if (size > MAX_TORRENT_FILE) throw new Error('That link is too big to be a .torrent file')
      chunks.push(chunk)
    }
    buf = Buffer.concat(chunks)
  } else if (/^([a-f0-9]{40}|[a-z2-7]{32})$/i.test(input) && !fs.existsSync(input)) {
    return { parsed: await parseTorrent(input), magnet: `magnet:?xt=urn:btih:${input}` }
  } else {
    let stat
    try { stat = fs.statSync(input) } catch { throw new Error(`File not found: ${input}`) }
    if (!stat.isFile()) throw new Error('That is not a .torrent file')
    if (stat.size > MAX_TORRENT_FILE) throw new Error('That file is too big to be a .torrent file')
    buf = fs.readFileSync(input)
  }
  try { return { parsed: await parseTorrent(new Uint8Array(buf)) } } catch {
    throw new Error('That is not a valid .torrent file')
  }
}

/**
 * Owns the list of torrents. An entry only has a live WebTorrent object while
 * it is working; pausing or queueing drops the connections and keeps the
 * progress on disk, so resuming and restarting are the same operation.
 *
 * Entry status: metadata, choosing, queued, checking, downloading, paused,
 * done, seeding, error.
 *
 * Events: choose, finished, shared (sharing stopped at its goal), warning,
 * torrentWarning, fatal.
 */
export class Engine extends EventEmitter {
  constructor ({ home, dir, max = 3, stallAfter = 300, undoFor = 10, share = false, goal = null, down = -1, up = -1, unclean = false, client = {} }) {
    super()
    this.home = home
    this.dir = path.resolve(dir)
    this.max = max
    this.stallAfter = stallAfter // seconds without data before the next one may start
    this.limits = { down, up, slow: false }
    this.share = share
    this.goal = validGoal(goal) ? goal : null // when new torrents stop sharing
    this.undoFor = undoFor // seconds in which a removal can be undone
    this.removed = [] // { entry, index, deleteFiles, stopped, timer }, latest last
    this.media = new Media(this)
    this.entries = []
    this.takeAll = false // download every file of a torrent without asking
    this.closed = false
    this.unsaved = false
    fs.mkdirSync(home, { recursive: true, mode: 0o700 })
    this.client = new WebTorrent({ downloadLimit: down, uploadLimit: up, maxConns: 60, ...client })
    // WebTorrent carries on after smaller problems. Windows, for example, can
    // refuse the UDP port, and then it only uses TCP.
    this.client.on('error', err => { if (this.client.destroyed) this.emit('fatal', err) })
    this.restore(unclean)
    this.timer = setInterval(() => this.tick(), 1000)
  }

  file (entry, ext) { return path.join(this.home, `${entry.hash}.${ext}`) }

  // ---- saved state ----

  restore (unclean = false) {
    let saved
    try {
      saved = JSON.parse(fs.readFileSync(path.join(this.home, 'state.json'), 'utf8'))
      if (!Array.isArray(saved?.entries)) throw new Error('The saved list has no entries')
    } catch (err) {
      if (err.code === 'ENOENT') return
      // Keep the unreadable list so nothing is lost, and start a new one.
      fs.renameSync(path.join(this.home, 'state.json'), path.join(this.home, `state.broken-${Date.now()}.json`))
      return
    }
    for (const s of saved.entries) {
      if (!validSaved(s)) continue
      const entry = this.makeEntry(s)
      // The app did not close properly last time, so the saved progress may
      // name pieces that never reached the disk. Read the files again instead.
      if (unclean && entry.status !== 'done') entry.recheck = true
      if (entry.files.length && !fs.existsSync(this.file(entry, 'torrent'))) {
        if (!entry.magnet) continue
        entry.files = []
      }
      this.entries.push(entry)
    }
  }

  makeEntry (s) {
    return {
      hash: s.hash,
      magnet: s.magnet ?? null,
      name: s.name,
      dir: s.dir ?? this.dir,
      files: s.files ?? [], // { path, length, selected, padding, done, got }
      status: s.status ?? 'queued',
      autoAll: s.autoAll ?? false,
      confirmed: s.confirmed ?? false,
      share: s.share ?? this.share,
      // Lists saved before goals existed have none: they keep sharing, as they did.
      goal: validGoal(s.goal) ? s.goal : null,
      seeded: Number.isFinite(s.seeded) && s.seeded > 0 ? s.seeded : 0, // seconds shared after finishing
      uploaded: s.uploaded ?? 0,
      size: s.size ?? 0,
      got: s.got ?? 0,
      addedAt: s.addedAt ?? Date.now(),
      error: s.error ?? null,
      recheck: s.recheck ?? false,
      torrent: null,
      peers: [],
      known: Array.isArray(s.known) ? s.known.filter(a => typeof a === 'string') : [], // who was connected last
      history: [],
      idle: 0, // seconds without data; not clock time, which jumps after sleep
      down: 0,
      up: 0
    }
  }

  save () {
    if (this.sealed) return
    const keep = ['hash', 'magnet', 'name', 'dir', 'files', 'status', 'autoAll', 'confirmed',
      'share', 'goal', 'seeded', 'uploaded', 'size', 'got', 'addedAt', 'error', 'recheck', 'known']
    // What can still be undone is saved too: after a crash it is simply back.
    const all = [...this.entries]
    for (const p of this.removed.toReversed()) all.splice(p.index, 0, p.entry)
    const entries = all.map(e => Object.fromEntries(keep.map(k => [k, e[k]])))
    this.write(path.join(this.home, 'state.json'), JSON.stringify({ version: 1, entries }, null, 1))
  }

  // Saving happens all the time and in many places, so a full disk must not
  // stop the app there. Say it once, and try again at the next save.
  write (file, data) {
    try { writeAtomic(file, data) } catch (err) {
      if (!this.unsaved) this.emit('warning', `Could not save your list: ${err.code === 'ENOSPC' ? 'the disk is full' : err.message}`)
      this.unsaved = true
      return false
    }
    this.unsaved = false
    return true
  }

  saveProgress (entry) {
    if (!entry.torrent?.ready || !entry.dirty) return
    entry.dirty = !this.write(this.file(entry, 'bits'), entry.torrent.bitfield.buffer)
  }

  /** Changes any of { down, up, slow }, also while downloads run. */
  setLimits (changes) {
    Object.assign(this.limits, changes)
    for (const [way, throttle] of [['down', 'throttleDownload'], ['up', 'throttleUpload']]) {
      // Data that already waits was cut to fit the old limit. Under a much lower
      // one it never gets through, and the connection is lost. Let it go first.
      this.client[throttle](-1)
      this.client[throttle](effective(this.limits, way))
    }
  }

  // ---- list operations ----

  /** Picks up everything that was unfinished when the app last closed. */
  start () {
    for (const e of this.entries) this.wake(e)
    this.pump()
  }

  // Goes on with one that has no connections, wherever it was.
  wake (entry) {
    this.markDownloaded(entry)
    if (['checking', 'downloading'].includes(entry.status)) entry.status = 'queued'
    if (entry.status === 'metadata' && !entry.arriving) this.fetchMetadata(entry)
    if (entry.status === 'seeding') this.launch(entry)
  }

  async add (text, { all = false, dir, share, goal } = {}) {
    const { parsed, magnet } = await load(text)
    // Finish removing the same one first, so that nothing is deleted later on.
    const leaving = this.removed.find(p => p.entry.hash === parsed.infoHash)
    if (leaving) await this.finishRemoval(leaving)
    if (this.closed) return null
    const existing = this.entries.find(e => e.hash === parsed.infoHash)
    if (existing) throw new Error(`Already in your list: ${existing.name}`)
    const entry = this.makeEntry({
      hash: parsed.infoHash,
      magnet,
      name: parsed.name || `Torrent ${parsed.infoHash.slice(0, 8)}`,
      autoAll: all,
      dir: dir ? path.resolve(dir) : undefined,
      share,
      // null from --share means no goal, so only a missing one takes the usual.
      goal: goal === undefined ? this.goal : goal,
      status: 'metadata'
    })
    if (parsed.files) this.gotMetadata(entry, parsed)
    this.entries.push(entry)
    if (entry.status === 'metadata') this.fetchMetadata(entry)
    this.save()
    this.pump()
    return entry
  }

  // Trackers are checked once the torrent is read and before it contacts
  // anybody. The rest is for explaining later how the search went.
  protect (entry, t) {
    entry.startedAt = Date.now()
    entry.answeredAt = null
    entry.found = new Set()
    t.on('trackerAnnounce', () => { entry.answeredAt = Date.now() })
    t.on('peer', peer => { if (entry.found.size < 1000) entry.found.add(peer) })
    t.once('infoHash', () => { t.announce = publicTrackers(t.announce) })
  }

  fetchMetadata (entry) {
    entry.status = 'metadata'
    const t = this.client.add(entry.magnet, { path: entry.dir, deselect: true })
    entry.torrent = t
    this.protect(entry, t)
    t.on('warning', err => this.emit('torrentWarning', entry, err))
    t.on('error', err => this.fail(entry, err))
    t.on('metadata', () => {
      if (entry.torrent !== t) return
      // Remember who answered, so the download does not start from zero.
      entry.peers = addresses(t)
      const parsed = { ...pickParsed(t) }
      entry.torrent = null
      entry.arriving = true
      t.destroy(() => {
        entry.arriving = false
        if (this.closed || !this.entries.includes(entry)) return
        // Paused while the connections were closing: keep what was found, and stay paused.
        const hold = entry.status === 'paused'
        try { this.gotMetadata(entry, parsed, { hold }) } catch (err) { return this.fail(entry, err) }
        this.save()
        this.pump()
      })
    })
  }

  // Checks the paths as they will really be saved: "a/?" becomes the folder "a".
  checkPaths (dir, files) {
    this.diskPaths({ dir, files }).forEach((full, i) => {
      const folder = path.resolve(dir, path.dirname(safePath(files[i].path)))
      if (!inside(dir, full) || path.dirname(full) !== folder) {
        throw new Error('Refused: this torrent has a file name that is not safe to save')
      }
    })
  }

  gotMetadata (entry, parsed, { hold = false } = {}) {
    this.checkPaths(entry.dir, parsed.files)
    writeAtomic(this.file(entry, 'torrent'), toTorrentFile(parsed))
    fs.rmSync(this.file(entry, 'bits'), { force: true })
    entry.name = parsed.name
    entry.files = parsed.files.map(f => {
      const padding = isPadding(f.path)
      return { path: f.path, length: f.length, selected: !padding, padding, done: false }
    })
    this.measure(entry)
    if (entry.autoAll || this.takeAll) {
      entry.confirmed = true
      this.warnSpace(entry)
    }
    if (hold) {
      entry.status = 'paused'
    } else if (entry.confirmed) {
      entry.status = 'queued'
    } else {
      entry.status = 'choosing'
      queueMicrotask(() => this.emit('choose', entry))
    }
  }

  /** The folder can change until something may have been saved in it. */
  canMove (entry) { return !entry.torrent && !fs.existsSync(this.file(entry, 'bits')) }

  /** Sets which files to download, and where; `selected` is a list of booleans. */
  async choose (entry, selected, { dir = entry.dir } = {}) {
    if (!selected.some(Boolean)) throw new Error('Pick at least one file')
    dir = path.resolve(dir)
    if (dir !== entry.dir) {
      if (!this.canMove(entry)) throw new Error(STARTED)
      this.checkPaths(dir, entry.files)
      entry.dir = dir
    }
    await this.stop(entry)
    entry.files.forEach((f, i) => { f.selected = !!selected[i] && !f.padding })
    entry.confirmed = true
    entry.error = null
    entry.status = 'queued'
    this.measure(entry)
    this.save()
    this.pump()
  }

  // Nobody sees the file list, which shows the free space, with --all.
  async warnSpace (entry) {
    const free = await freeSpace(entry.dir).catch(() => undefined)
    const problem = spaceProblem(missing(entry.files.filter(f => f.selected)), free, entry.name)
    if (problem) this.emit('warning', problem)
  }

  measure (entry) {
    entry.size = entry.files.reduce((n, f) => n + (f.selected ? f.length : 0), 0)
  }

  async pause (entry) {
    if (['choosing', 'done', 'paused'].includes(entry.status)) return
    const was = entry.status
    entry.status = was === 'seeding' ? 'done' : 'paused'
    if (was === 'seeding') entry.share = false
    await this.stop(entry)
    this.save()
    this.pump()
  }

  resume (entry) {
    if (!['paused', 'error'].includes(entry.status)) return
    entry.error = null
    if (entry.arriving) entry.status = 'metadata' // the details are on their way
    else if (!entry.files.length) this.fetchMetadata(entry)
    else if (!entry.confirmed) { entry.status = 'choosing'; this.emit('choose', entry) } else entry.status = 'queued'
    this.save()
    this.pump()
  }

  /** How many players are reading a file through the app right now. */
  get watching () { return this.media.open }

  /** Gets a file ready for a player: { file } when it is finished, else { url }. */
  async play (entry, index) {
    const file = entry.files[index]
    if (!entry.confirmed) throw new Error('Choose the files to download first')
    if (!file?.selected) throw new Error('This file was not chosen for download. Press f to add it')
    if (file.done) return { file: this.diskPaths(entry)[index] }
    this.resume(entry)
    // Somebody is waiting for this one, so it does not wait in line.
    if (entry.status === 'queued' && !entry.stopping) this.launch(entry)
    return { url: await this.media.address(entry, index) }
  }

  toggleShare (entry) { return this.setShare(entry, { share: !entry.share }) }

  /**
   * Sets whether it shares after it finishes, and until when. Returns true when
   * it is finished and has already shared that much, so sharing stays off.
   */
  async setShare (entry, { share, goal = entry.goal }) {
    entry.share = !!share
    entry.goal = validGoal(goal) ? goal : null
    const finished = ['done', 'seeding'].includes(entry.status)
    const enough = entry.share && finished && goalMet(entry)
    if (enough) entry.share = false
    if (entry.share && entry.status === 'done') this.launch(entry)
    else if (!entry.share && entry.status === 'seeding') {
      entry.status = 'done'
      await this.stop(entry)
    }
    this.save()
    return enough
  }

  /** Takes it off the list now, and deletes its files when undo is over. */
  async removeLater (entry, { deleteFiles = false } = {}) {
    const index = this.entries.indexOf(entry)
    if (index < 0) return
    this.entries = this.entries.filter(e => e !== entry)
    const p = { entry, index, deleteFiles, stopped: this.stop(entry) }
    p.timer = setTimeout(() => this.finishRemoval(p), this.undoFor * 1000)
    this.removed.push(p)
    this.save()
    await p.stopped
    this.pump()
  }

  /** Brings back the last one that was removed. Returns it, or null. */
  async undo () {
    const p = this.removed.pop()
    if (!p) return null
    clearTimeout(p.timer)
    this.entries = this.entries.toSpliced(p.index, 0, p.entry)
    await p.stopped
    if (this.closed) return null
    this.wake(p.entry)
    this.save()
    this.pump()
    return p.entry
  }

  async finishRemoval (p) {
    clearTimeout(p.timer)
    this.removed = this.removed.filter(other => other !== p)
    if (!this.closed) await p.stopped // when closing, everything has stopped already
    try { this.forget(p.entry, p.deleteFiles) } catch (err) {
      this.emit('warning', `Could not delete everything of ${p.entry.name} (${err.code ?? err.message})`)
    }
    this.save()
  }

  forget (entry, deleteFiles) {
    for (const ext of ['torrent', 'bits']) fs.rmSync(this.file(entry, ext), { force: true })
    if (deleteFiles) this.deleteFiles(entry)
  }

  /** Removes it at once, without a way back. */
  async remove (entry, { deleteFiles = false } = {}) {
    this.entries = this.entries.filter(e => e !== entry)
    await this.stop(entry)
    this.forget(entry, deleteFiles)
    this.save()
    this.pump()
  }

  /**
   * Where each file really lives on disk. The storage library adjusts some
   * names, so ask it instead of guessing (building a store opens no files).
   */
  diskPaths (entry) {
    if (!entry.files.length) return []
    const files = entry.files.map(f => ({ path: f.path, length: f.length }))
    const total = files.reduce((n, f) => n + f.length, 0)
    return new Store(total + 1, { path: entry.dir, files }).files.map(f => f.path)
  }

  /** The top-level names a torrent creates in its folder, usually just one. */
  roots (entry) {
    return [...new Set(this.diskPaths(entry).map(p => path.join(entry.dir, path.relative(entry.dir, p).split(path.sep)[0])))]
  }

  deleteFiles (entry) {
    const folders = new Set()
    const others = [...this.entries, ...this.removed.map(p => p.entry)].filter(e => e !== entry)
    const used = new Set(others.flatMap(e => this.diskPaths(e)).map(p => p.toLowerCase()))
    for (const full of this.diskPaths(entry)) {
      if (!inside(entry.dir, full) || used.has(full.toLowerCase())) continue
      fs.rmSync(full, { force: true })
      for (let d = path.dirname(full); inside(entry.dir, d); d = path.dirname(d)) folders.add(d)
    }
    // The separate folder made when the name was already taken.
    if (path.basename(entry.dir) === entry.hash.slice(0, 8)) folders.add(entry.dir)
    // Deepest first, and only folders that are now empty: other files stay.
    for (const d of [...folders].sort((a, b) => b.length - a.length)) {
      try { fs.rmdirSync(d) } catch {}
    }
  }

  // ---- running torrents ----

  get running () {
    return this.entries.filter(e => e.status === 'checking' || e.status === 'downloading')
  }

  // One that stands still gives up its place in line, but goes on looking. When
  // data arrives again it counts again, and nothing is stopped to make room.
  gaveUpPlace (entry) { return entry.status === 'downloading' && entry.idle >= this.stallAfter }

  get active () { return this.running.filter(e => !this.gaveUpPlace(e)).length }

  // The list's order is the line: the first one waiting starts first.
  pump () {
    if (this.closed) return
    for (const e of this.entries) {
      if (e.status !== 'queued' || e.stopping) continue
      // Asked to start now: it does not wait for a free place.
      if (e.now) { this.launch(e); continue }
      if (this.active < this.max && this.running.length < Math.max(this.max, MOST)) this.launch(e)
    }
  }

  // ---- order ----

  /**
   * Moves it up (by < 0) or down in the list, past `by` of the ones in
   * `among`, which is what the filter shows. The ones it hides keep their
   * order. Returns true when it moved. The order is saved, so it stays.
   */
  move (entry, by, among = this.entries) {
    const list = moved(this.entries, entry, by, among)
    if (!list) return false
    this.entries = list
    this.save()
    this.pump()
    return true
  }

  /**
   * Starts it now, even when as many run as may. It goes first in line, so it
   * is also among the first to go on after a restart. Says what happened:
   * started, waiting (it is still finding its details or is being paused),
   * choosing (somebody has to choose its files first), running, finished or gone.
   */
  startNow (entry) {
    if (!this.entries.includes(entry)) return 'gone'
    if (['done', 'seeding'].includes(entry.status)) return 'finished'
    if (['checking', 'downloading'].includes(entry.status)) return 'running'
    this.resume(entry)
    this.entries = ahead(this.entries, entry)
    entry.now = true // also once the files are chosen or the details arrive
    this.save()
    if (entry.status === 'choosing') return 'choosing'
    this.pump()
    return ['queued', 'metadata'].includes(entry.status) ? 'waiting' : 'started'
  }

  nameTaken (entry) {
    const roots = this.roots(entry)
    if (roots.some(r => fs.existsSync(r))) return true
    const others = new Set(this.entries.filter(e => e !== entry).flatMap(e => this.roots(e)).map(r => r.toLowerCase()))
    return roots.some(r => others.has(r.toLowerCase()))
  }

  launch (entry) {
    entry.now = false
    const sharing = entry.status === 'done' || entry.status === 'seeding'
    entry.status = sharing ? 'seeding' : 'checking'
    let bitfield
    let meta
    let started
    try {
      meta = new Uint8Array(fs.readFileSync(this.file(entry, 'torrent')))
      started = fs.existsSync(this.file(entry, 'bits'))
      if (started && !entry.recheck) bitfield = new Uint8Array(fs.readFileSync(this.file(entry, 'bits')))
      fs.mkdirSync(entry.dir, { recursive: true })
    } catch (err) { return this.fail(entry, err) }

    const occupied = !started && this.nameTaken(entry)

    const t = this.client.add(meta, { path: entry.dir, store: Store, deselect: true, bitfield, strategy: 'rarest' })
    entry.torrent = t
    entry.idle = 0
    entry.baseUploaded = entry.uploaded
    this.protect(entry, t)
    t.on('warning', err => this.emit('torrentWarning', entry, err))
    t.on('error', err => this.fail(entry, err))
    t.on('verified', () => { entry.dirty = true })
    t.on('ready', () => {
      if (entry.torrent !== t) return
      // Something else already lives under this name and none of it belongs to
      // this torrent, so use a separate folder instead of overwriting it.
      if (occupied && !t.pieces.some((_, i) => t.bitfield.get(i))) {
        entry.torrent = null
        entry.dir = path.join(entry.dir, entry.hash.slice(0, 8))
        entry.status = 'queued'
        entry.stopping = true
        t.destroy(() => {
          entry.stopping = false
          this.save()
          this.pump()
        })
        return
      }
      entry.dirty = true
      entry.recheck = false // every piece has just been read and checked
      t.files.forEach((f, i) => { if (entry.files[i].selected) f.select() })
      for (const peer of new Set([...entry.peers, ...entry.known])) t.addPeer(peer)
      entry.peers = []
      if (!sharing) entry.status = 'downloading'
      this.checkDone(entry)
      if (entry.status === 'seeding' && entry.files.some(f => f.selected && !f.done)) {
        entry.status = 'downloading' // files went missing since it finished
      }
      for (const f of t.files) f.on('done', () => queueMicrotask(() => this.checkDone(entry)))
    })
  }

  // It has shared as much as was asked: it stops like a pause would.
  async shared (entry) {
    entry.status = 'done'
    entry.share = false
    // Saved and said at once: closing the connections can take a while, and
    // the background copy sees nothing left to do and closes before that.
    this.save()
    this.emit('shared', entry)
    await this.stop(entry)
    entry.known = [] // no reason to keep their addresses
    this.save()
    this.pump()
  }

  checkDone (entry) {
    const t = entry.torrent
    if (!t?.ready) return
    entry.files.forEach((f, i) => { f.done = hasFile(t, t.files[i]) })
    const marked = this.markDownloaded(entry)
    if (entry.status !== 'downloading' || entry.files.some(f => f.selected && !f.done)) return
    try { this.createEmptyFiles(entry) } catch (err) { return this.fail(entry, err) }
    entry.got = entry.size
    entry.history = []
    // What it uploaded while downloading counts, so the goal may be met already.
    if (entry.share && goalMet(entry)) entry.share = false
    entry.status = entry.share ? 'seeding' : 'done'
    const finish = entry.share ? Promise.resolve(this.saveProgress(entry)) : this.stop(entry)
    Promise.all([finish, marked]).then(() => {
      if (entry.status === 'done') entry.known = [] // no reason to keep their addresses
      this.save()
      this.emit('finished', entry)
      this.pump()
    })
  }

  async markDownloaded (entry) {
    const paths = this.diskPaths(entry)
    const fresh = entry.files.map((f, i) => [f, paths[i]]).filter(([f]) => f.done && f.selected && !f.marked)
    if (!fresh.length) return
    for (const [f] of fresh) f.marked = true
    try { await quarantine(fresh.map(([, p]) => p)) } catch {
      for (const [f] of fresh) f.marked = false
      this.emit('warning', `Could not mark ${entry.name} as downloaded, so it will open without a check`)
    }
  }

  // The storage library only writes files that have content.
  createEmptyFiles (entry) {
    const paths = this.diskPaths(entry)
    entry.files.forEach((f, i) => {
      if (!f.selected || f.length) return
      fs.mkdirSync(path.dirname(paths[i]), { recursive: true })
      fs.closeSync(fs.openSync(paths[i], 'a'))
      // Windows can open a folder this way without complaining.
      if (!fs.statSync(paths[i]).isFile()) throw new Error(`A folder is in the way of ${path.basename(paths[i])}`)
    })
  }

  fail (entry, err) {
    if (!this.entries.includes(entry)) return
    entry.status = 'error'
    entry.error = err.code === 'ENOSPC' ? 'The disk is full' : err.code === 'EACCES' || err.code === 'EPERM'
      ? `No permission to write to ${entry.dir}`
      : err.message
    const t = entry.torrent
    entry.torrent = null
    if (t && !t.destroyed) t.destroy()
    entry.down = entry.up = 0
    this.save()
    this.pump()
  }

  async stop (entry) {
    const t = entry.torrent
    if (!t) return
    this.sample(entry)
    this.saveProgress(entry)
    entry.torrent = null
    entry.down = entry.up = 0
    entry.stopping = true
    await new Promise(resolve => t.destroyed ? resolve() : t.destroy(resolve))
    entry.stopping = false
  }

  sample (entry) {
    const t = entry.torrent
    if (!t) return
    entry.down = entry.status === 'downloading' ? t.downloadSpeed : 0
    entry.up = t.uploadSpeed
    entry.numPeers = t.numPeers
    // Kept when everybody leaves, so going on later does not start from zero.
    if (t.wires.length) entry.known = addresses(t)
    if (!t.ready || entry.status === 'metadata') return
    entry.uploaded = (entry.baseUploaded ?? 0) + t.uploaded
    t.files.forEach((f, i) => { entry.files[i].got = f.downloaded })
    entry.got = entry.files.reduce((n, f) => n + (f.selected ? f.got : 0), 0)
  }

  /** What explain() needs to say why a download is not faster. */
  facts (entry) {
    const t = entry.torrent
    const seconds = since => since ? (Date.now() - since) / 1000 : null
    const wires = t?.wires ?? []
    const helpful = wires.filter(wantedFrom(entry))
    return {
      status: entry.status,
      error: entry.error,
      gaveUpPlace: this.gaveUpPlace(entry),
      down: entry.down,
      total: this.entries.reduce((n, e) => n + e.down, 0),
      limit: effective(this.limits, 'down'),
      slow: this.limits.slow,
      max: this.max,
      age: t ? seconds(entry.startedAt) : 0,
      found: t ? Math.max(others(entry.found, this.client.torrentPort), wires.length) : 0,
      connected: wires.length,
      useful: helpful.length,
      open: helpful.filter(w => !w.peerChoking).length,
      // The others need browser technology that is switched off here.
      trackers: (t?.announce ?? []).filter(url => /^(https?|udp):/.test(url)).length,
      answered: t ? seconds(entry.answeredAt) : null,
      dht: this.client.dht && t && !t.private ? this.client.dht.toJSON().nodes.length : null
    }
  }

  review (entry) {
    entry.facts = this.facts(entry)
    entry.why = explain(entry.facts)
  }

  tick () {
    for (const e of this.entries) this.sample(e)
    for (const e of this.entries) {
      if (e.status === 'downloading') {
        e.history.push(e.down)
        if (e.history.length > 400) e.history.shift()
        e.idle = e.down > 0 ? 0 : e.idle + 1
        if (e.idle === this.stallAfter) this.pump()
      }
      // Seconds, not clock time, like idle: a computer that sleeps shares nothing.
      if (e.status === 'seeding' && e.torrent?.ready) {
        e.seeded++
        if (goalMet(e)) this.shared(e)
      }
      this.review(e)
    }
    this.ticks = (this.ticks ?? 0) + 1
    if (this.ticks % 10 === 0 && this.entries.some(e => e.torrent)) {
      for (const e of this.entries) this.saveProgress(e)
      this.save()
    }
  }

  eta (entry) {
    const recent = entry.history.slice(-10)
    const avg = recent.reduce((a, b) => a + b, 0) / (recent.length || 1)
    return avg > 0 ? (entry.size - entry.got) / avg : Infinity
  }

  async close () {
    if (this.closed) return
    this.closed = true
    this.media.close()
    clearInterval(this.timer)
    for (const e of this.entries) { this.sample(e); this.saveProgress(e) }
    this.save()
    if (!this.client.destroyed) await this.disconnect()
    for (const p of this.removed) await this.finishRemoval(p)
    // Whatever was still being finished is included. Nothing is written after
    // this, because another copy may already be using the same folder.
    this.save()
    this.sealed = true
  }

  async disconnect () {
    let timer
    await Promise.race([
      new Promise(resolve => this.client.destroy(resolve)),
      new Promise(resolve => { timer = setTimeout(resolve, 3000) })
    ])
    clearTimeout(timer)
  }
}

function addresses (t) {
  return t.wires.filter(w => w.remoteAddress && w.remotePort)
    .map(w => `${w.remoteAddress.includes(':') ? `[${w.remoteAddress}]` : w.remoteAddress}:${w.remotePort}`)
}

// How many of these addresses are other people. Trackers list this computer too,
// under its public address and our port, and sometimes from earlier runs as well.
function others (found, ownPort) {
  const split = [...found].map(address => {
    const at = String(address).lastIndexOf(':')
    return [String(address).slice(0, at), Number(String(address).slice(at + 1))]
  })
  const own = new Set(split.filter(([, port]) => port === ownPort).map(([host]) => host))
  return split.filter(([host]) => !own.has(host)).length
}

// Tells whether a connected person has any of the parts that are still needed.
function wantedFrom (entry) {
  const t = entry.torrent
  if (!t?.ready || entry.status !== 'downloading') return () => false
  const needed = new Set()
  t.files.forEach((f, i) => {
    if (!entry.files[i].selected || !f.length) return
    for (let p = f._startPiece; p <= f._endPiece; p++) if (!t.bitfield.get(p)) needed.add(p)
  })
  return wire => {
    for (const p of needed) if (wire.peerPieces.get(p)) return true
    return false
  }
}

function hasFile (t, f) {
  if (!f.length) return true
  for (let i = f._startPiece; i <= f._endPiece; i++) if (!t.bitfield.get(i)) return false
  return true
}

function validSaved (s) {
  return typeof s?.hash === 'string' && typeof s.name === 'string' && (s.files === undefined || Array.isArray(s.files))
}

function pickParsed (t) {
  const { info, infoHash, name, announce, urlList, files, created, createdBy, comment } = t
  return {
    info, infoHash, name, announce, urlList, created, createdBy, comment,
    private: t.private,
    files: files.map(f => ({ path: f.path, length: f.length }))
  }
}
