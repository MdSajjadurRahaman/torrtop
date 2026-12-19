import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { normalizeInput, STARTED } from './engine.js'
import { working } from './background.js'
import { matching } from './format.js'
import { goalText, goalWords, readGoal } from './goal.js'
import { receive } from './inbox.js'
import { ADVICE, limitText, readLimit, savedLimits } from './limits.js'
import { notification, title, TITLE } from './notify.js'
import { openCommand, playable, playerFor } from './player.js'
import { folderProblem, freeSpace, revealCommand } from './system.js'
import { THEME_NAMES, THEMES, firstTheme } from './theme.js'
import { render } from './view.js'

const ENTER = TITLE.save + '\x1b[?1049h\x1b[?25l\x1b[?2004h'
const FOLDERS = 5 // how many recent folders to remember
const LEAVE = '\x1b[?2004l\x1b[?25h\x1b[?1049l\x1b[0m' + TITLE.restore

/** Keyboard handling and the draw loop. Everything visible comes from view.js. */
export class App {
  constructor (engine, { settingsFile, inbox, given = [], limits, open, playerFor: find = playerFor }) {
    this.open = open ?? ((...args) => this.run(...args))
    this.playerFor = find
    this.engine = engine
    this.settingsFile = settingsFile
    this.inbox = inbox
    this.ui = {
      theme: firstTheme(), time: 0, entries: engine.entries, dir: engine.dir, index: 0, top: 0,
      limits: engine.limits, filter: '', typing: false,
      details: false, modal: null, toast: null, history: [], pieces: e => this.pieces(e)
    }
    let saved = {}
    try { saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) ?? {} } catch {}
    if (THEME_NAMES.includes(saved.theme)) this.ui.theme = saved.theme
    this.folders = Array.isArray(saved.folders) ? saved.folders.filter(f => typeof f === 'string' && path.isAbsolute(f)).slice(0, FOLDERS) : []
    // Limits that only count for this run are used, but not saved.
    this.savedLimits = { down: -1, up: -1, ...savedLimits(saved, []) }
    engine.setLimits(savedLimits(limits ?? saved, given))
    this.screen = []
    this.paste = null
    this.burst = null
    this.unseen = 0 // downloads that finished since the last key
  }

  // The position in the list counts only what the filter lets through.
  get shown () { return matching(this.engine.entries, this.ui.filter) }
  get current () { return this.shown[this.ui.index] }

  // Whatever was selected stays selected when it is still there.
  setFilter (text) {
    const was = this.current
    this.ui.filter = text
    this.ui.index = Math.max(0, this.shown.indexOf(was))
  }

  select (entry) {
    if (!this.shown.includes(entry)) { this.ui.filter = ''; this.ui.typing = false }
    this.ui.index = this.shown.indexOf(entry)
  }

  start () {
    const { stdin, stdout } = process
    this.restore = () => {
      if (this.restored) return
      this.restored = true
      stdout.write(LEAVE)
      if (stdin.isTTY) stdin.setRawMode(false)
    }
    process.on('exit', this.restore)
    stdout.write(ENTER)
    // Library messages would land in the middle of the picture.
    for (const k of ['log', 'info', 'warn', 'error', 'debug']) console[k] = () => {}

    stdin.on('data', chunk => this.onData(chunk)) // must come before the key events
    readline.emitKeypressEvents(stdin)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('keypress', (s, key) => { this.onKey(s, key ?? {}); this.draw() })
    stdout.on('resize', () => { this.screen = []; this.draw() })

    this.engine.on('choose', e => this.openFiles(e))
    this.engine.on('finished', e => this.finished(e))
    this.engine.on('shared', e => this.say(`Stopped sharing at its goal (${goalText(e.goal)}): ${e.name}`))
    this.engine.on('warning', text => this.say(text, true))
    this.began = performance.now()
    this.frames = setInterval(() => this.draw(), 100)
    this.seconds = setInterval(() => {
      this.ui.history.push(this.engine.entries.reduce((n, e) => n + e.down, 0))
      if (this.ui.history.length > 1000) this.ui.history.shift()
      this.readInbox()
    }, 1000)
    this.draw()
  }

  stop () {
    clearInterval(this.frames)
    clearInterval(this.seconds)
    process.stdin.pause()
    this.restore()
  }

  draw () {
    if (this.restored) return
    const ui = this.ui
    ui.time = (performance.now() - this.began) / 1000
    ui.entries = this.engine.entries
    ui.index = Math.max(0, Math.min(ui.index, this.shown.length - 1))
    if (ui.toast && ui.toast.until < ui.time) ui.toast = null
    for (const e of ui.entries) e.eta = this.engine.eta(e)
    const lines = render(ui, process.stdout.columns || 80, process.stdout.rows || 24)
    let out = ''
    lines.forEach((line, i) => { if (line !== this.screen[i]) out += `\x1b[${i + 1};1H${line}` })
    this.screen = lines
    const name = title(ui.entries, this.unseen)
    if (name !== this.title) out += `\x1b]2;${name}\x07`
    this.title = name
    // The wrapper asks the terminal to show the whole frame at once.
    if (out) process.stdout.write(`\x1b[?2026h${out}\x1b[?2026l`)
  }

  saveSettings () {
    try {
      fs.writeFileSync(this.settingsFile, JSON.stringify({ theme: this.ui.theme, ...this.savedLimits, folders: this.folders }))
    } catch { this.say('Could not save your settings', true) }
  }

  say (text, bad = false, seconds = 5) { this.ui.toast = { text, bad, until: this.ui.time + seconds } }

  // Stays until somebody presses a key, because they may be away.
  finished (entry) {
    if (this.restored) return
    this.unseen++
    this.say(this.unseen > 1 ? `${this.unseen} finished, the last one: ${entry.name}` : `Finished: ${entry.name}`, false, Infinity)
    process.stdout.write(notification(`Finished: ${entry.name}`))
  }

  seen () {
    this.unseen = 0
    if (this.ui.toast?.until === Infinity) this.ui.toast.until = this.ui.time + 5
  }

  attempt (promise) { return Promise.resolve(promise).catch(err => this.say(err.message, true)) }

  pieces (entry) {
    const count = entry.torrent?.ready ? entry.torrent.pieces.length : 0
    if (count) return { count, has: i => entry.torrent.bitfield.get(i) }
    const key = `${entry.status}:${entry.got}`
    if (entry.mapKey !== key) {
      entry.mapKey = key
      try { entry.map = fs.readFileSync(this.engine.file(entry, 'bits')) } catch { entry.map = null }
    }
    const bits = entry.map
    return bits && { count: bits.length * 8, has: i => bits[i >> 3] & (128 >> (i & 7)) }
  }

  // One line that cannot be added does not hold back the others. Afterwards
  // the error says what went wrong and carries the lines that are left.
  async addAll (text, options) {
    const items = Array.isArray(text) ? text : text.split(/[\r\n]+/).map(s => s.trim()).filter(Boolean)
    const failed = []
    let problem
    for (const item of items) {
      try {
        const entry = await this.engine.add(item, options)
        if (entry) this.select(entry)
      } catch (err) {
        failed.push(item)
        problem ??= err.message
      }
    }
    if (!failed.length) return
    const message = items.length === 1 ? problem : `${failed.length} of ${items.length} not added. ${problem}`
    throw Object.assign(new Error(message), { failed })
  }

  // Links handed over by a second "torrtop <link>" command.
  readInbox () {
    for (const { items, options } of receive(this.inbox)) this.attempt(this.addAll(items, options))
  }

  openFiles (entry) {
    if (this.ui.modal) return
    if (!entry.files.length) return this.say('Still finding out what is in this torrent', true)
    const rows = entry.files.map((file, i) => ({ file, i, on: file.selected })).filter(r => !r.file.padding)
    this.showSpace({ type: 'files', entry, rows, index: 0, dir: entry.dir, editing: false })
  }

  openWhy (entry) {
    this.engine.review(entry)
    this.showSpace({ type: 'why', entry })
  }

  // Opens a box that also tells how much space is free.
  showSpace (modal) {
    this.ui.modal = modal
    modal.free = undefined
    const dir = modal.dir ?? modal.entry.dir
    freeSpace(dir).then(free => {
      if (dir === (modal.dir ?? modal.entry.dir)) modal.free = free // else another was chosen meanwhile
    }, () => {}) // unknown: shown without it
  }

  closeModal () {
    const was = this.ui.modal
    this.ui.modal = null
    // Several torrents can arrive at once: ask about the next one.
    const asked = (this.asked ??= new Set())
    if (was?.type === 'files') asked.add(was.entry.hash)
    const next = this.engine.entries.find(e => e.status === 'choosing' && !asked.has(e.hash))
    if (next) this.openFiles(next)
  }

  // Some terminals, mostly on Windows, send a paste as if it were typed, and a
  // link would then press a key with every letter. Many characters at once are
  // a paste: collect them until it goes quiet.
  onData (chunk) {
    const text = String(chunk)
    if (this.burst === null) {
      if (this.paste !== null || text.includes('\x1b') || new Set(text).size < 6) return
      this.burst = ''
    }
    this.burst += text
    clearTimeout(this.burstTimer)
    this.burstTimer = setTimeout(() => {
      const pasted = this.burst
      this.burst = null
      this.onPaste(pasted)
      this.draw()
    }, 80)
  }

  onPaste (text) {
    const m = this.ui.modal
    if (m?.editing) {
      const line = text.replace(/[\r\n]+/g, '')
      m.error = null
      try {
        const dropped = normalizeInput(line)
        m.folder = path.isAbsolute(dropped) ? dropped : m.folder + line
      } catch (err) { m.error = err.message }
    } else if (m?.type === 'add') { m.text += text.replace(/[\r\n]+$/, ''); m.error = null } else if (!m && this.ui.typing && !/^\s*(magnet:|https?:|file:)/i.test(text)) this.setFilter(this.ui.filter + text.replace(/[\r\n]+/g, ' ').trimEnd())
    else if (!m && text.trim()) this.attempt(this.addAll(text))
  }

  onKey (s, key) {
    this.seen()
    if (this.burst !== null) return
    if (key.name === 'paste-start') { this.paste = ''; return }
    if (key.name === 'paste-end') {
      const text = this.paste ?? ''
      this.paste = null
      this.onPaste(text)
      return
    }
    if (this.paste !== null) { this.paste += s ?? ''; return }
    if (key.ctrl && key.name === 'c') return this.quit()
    if (this.ui.modal) return this.onModalKey(s, key)

    if (this.ui.typing) return this.onFilterKey(s, key)

    const e = this.current
    // With shift, the chosen one moves in line instead of the cursor.
    if (key.shift && ['up', 'down', 'k', 'j'].includes(key.name)) return this.moveInLine(['up', 'k'].includes(key.name) ? -1 : 1)
    switch (key.name) {
      case 'up': case 'k': this.ui.index--; return
      case 'down': case 'j': this.ui.index++; return
      case 'q': return this.askQuit()
      case 'a': this.ui.modal = { type: 'add', text: '' }; return
      case 't': {
        this.ui.theme = THEME_NAMES[(THEME_NAMES.indexOf(this.ui.theme) + 1) % THEME_NAMES.length]
        this.say(`Colours: ${this.ui.theme}${THEMES[this.ui.theme].light ? ', for a light background' : ''}`)
        this.saveSettings()
        return
      }
      case 'u': return this.undo()
      case 'l': {
        const { down, up, slow } = this.engine.limits
        this.ui.modal = { type: 'limits', index: 0, down: limitText(down), up: limitText(up), slow }
        return
      }
    }
    if (s === '?' || s === 'h') { this.ui.modal = { type: 'help', top: 0 }; return }
    if (s === '/') { this.ui.typing = this.engine.entries.length > 0; return }
    if (key.name === 'escape') {
      // One step back at a time: the details first, then the filter.
      if (this.ui.details && e) this.ui.details = false
      else this.setFilter('')
      return
    }
    if (!e) return
    switch (key.name) {
      case 'return': if (e.status === 'choosing') this.openFiles(e); else this.ui.details = !this.ui.details; return
      case 'p': case 'space':
        if (e.status === 'choosing') this.openFiles(e)
        else if (['paused', 'error'].includes(e.status)) this.engine.resume(e)
        else if (e.status === 'done') this.say('This one is already finished')
        else this.attempt(this.engine.pause(e))
        return
      case 'f': return this.openFiles(e)
      case 'w': return this.openWhy(e)
      case 'v': return this.askPlay(e)
      case 's': return this.openShare(e)
      case 'n': return this.startNow(e)
      case 'o': return this.reveal(e)
      case 'r': case 'x': case 'delete': case 'backspace': this.ui.modal = { type: 'remove', entry: e, index: 0 }
    }
  }

  onFilterKey (s, key) {
    const { ui } = this
    if (key.shift && (key.name === 'up' || key.name === 'down')) this.moveInLine(key.name === 'up' ? -1 : 1)
    else if (key.name === 'up') ui.index = Math.max(0, ui.index - 1)
    else if (key.name === 'down') ui.index = Math.max(0, Math.min(ui.index + 1, this.shown.length - 1))
    else if (key.name === 'escape') { ui.typing = false; this.setFilter('') }
    else if (key.name === 'return') ui.typing = false
    else if (key.name === 'backspace') this.setFilter([...ui.filter].slice(0, -1).join(''))
    else if (key.ctrl && key.name === 'u') this.setFilter('')
    else if (s && !key.ctrl && !key.meta && s >= ' ') this.setFilter(ui.filter + s)
  }

  onModalKey (s, key) {
    const m = this.ui.modal
    if (m.editing) return this.onFolderKey(m, s, key)
    if (key.name === 'escape') return this.closeModal()
    const move = n => { const len = m.rows?.length ?? 3; m.index = (m.index + n + len) % len }
    if (m.type === 'help') {
      if (key.name === 'up' || key.name === 'k') m.top-- // view.js keeps it in range
      else if (key.name === 'down' || key.name === 'j') m.top++
      else this.closeModal()
      return
    }
    if (m.type === 'why') return this.closeModal()
    if (m.type === 'quit') {
      // Esc and q in quick succession arrive as alt+q, and esc means stay.
      if (!key.meta && (key.name === 'q' || key.name === 'return')) return this.quit()
      if (!key.meta && key.name === 'b' && working(this.engine.entries)) return this.quit({ background: true })
      return this.closeModal()
    }
    if (m.type === 'add') {
      if (m.busy) return
      m.error = null
      if (key.name === 'return') {
        if (!m.text.trim()) return this.closeModal()
        m.busy = true
        this.addAll(m.text).then(() => { if (this.ui.modal === m) this.closeModal() }, err => {
          m.busy = false
          m.error = err.message
          // What was added is gone from the box, so enter tries only the rest.
          m.text = err.failed?.join('\n') ?? m.text
          // The box was closed while this was being read: say it below instead.
          if (this.ui.modal !== m) this.say(err.message, true)
        })
      } else if (key.name === 'backspace') m.text = [...m.text].slice(0, -1).join('')
      else if (key.ctrl && key.name === 'u') m.text = ''
      else if (s && !key.ctrl && !key.meta && s >= ' ') m.text += s
      return
    }
    if (m.type === 'limits') return this.onLimitsKey(m, s, key, move)
    if (m.type === 'share') return this.onShareKey(m, s, key)
    if (key.name === 'up' || key.name === 'k') return move(-1)
    if (key.name === 'down' || key.name === 'j') return move(1)
    if (m.type === 'play') {
      if (key.name !== 'return') return
      this.closeModal()
      return this.attempt(this.play(m.entry, m.rows[m.index].i))
    }
    if (m.type === 'files') {
      m.error = null
      if (key.name === 'space') m.rows[m.index].on = !m.rows[m.index].on
      else if (key.name === 'a') {
        const on = !m.rows.every(r => r.on)
        for (const r of m.rows) r.on = on
      } else if (key.name === 'tab') {
        if (!this.engine.canMove(m.entry)) { m.error = STARTED; return }
        m.editing = true
        m.folder = m.dir
        // The usual folder first, then the ones used lately.
        m.recent = [...new Set([m.dir, this.engine.dir, ...this.folders])]
      } else if (key.name === 'return') {
        if (!m.rows.some(r => r.on)) { m.error = 'Tick at least one file'; return }
        const chosen = m.entry.files.map(() => false)
        for (const r of m.rows) chosen[r.i] = r.on
        this.attempt(this.engine.choose(m.entry, chosen, { dir: m.dir }))
        this.rememberFolder(m.dir)
        this.closeModal()
      }
      return
    }
    if (key.name === 'return') {
      if (m.index < 2) this.removeEntry(m.entry, m.index === 1)
      this.closeModal()
    }
  }

  onFolderKey (m, s, key) {
    m.error = null
    if (key.name === 'escape') m.editing = false
    else if (key.name === 'return' || key.name === 'tab') {
      // A plain name is a folder inside the usual one.
      let dir = this.engine.dir
      try {
        if (m.folder.trim()) dir = path.resolve(dir, normalizeInput(m.folder))
        m.error = folderProblem(dir)
      } catch (err) { m.error = err.message }
      if (m.error) return
      m.editing = false
      m.dir = dir
      this.showSpace(m)
    } else if (key.name === 'up' || key.name === 'down') {
      const step = key.name === 'up' ? -1 : 1
      const at = Math.max(0, m.recent.indexOf(m.folder))
      m.folder = m.recent[(at + step + m.recent.length) % m.recent.length]
    } else if (key.name === 'backspace') m.folder = [...m.folder].slice(0, -1).join('')
    else if (key.ctrl && key.name === 'u') m.folder = ''
    else if (s && !key.ctrl && !key.meta && s >= ' ') m.folder += s
  }

  rememberFolder (dir) {
    if (dir === this.engine.dir || dir === this.folders[0]) return
    this.folders = [dir, ...this.folders.filter(f => f !== dir)].slice(0, FOLDERS)
    this.saveSettings()
  }

  onLimitsKey (m, s, key, move) {
    const way = ['down', 'up'][m.index]
    m.error = null
    if (key.name === 'up') move(-1)
    else if (key.name === 'down' || key.name === 'tab') move(1)
    else if (s === 's' || (!way && key.name === 'space')) m.slow = !m.slow
    else if (key.name === 'return') {
      const limits = { down: readLimit(m.down), up: readLimit(m.up), slow: m.slow }
      if (limits.down === null || limits.up === null) {
        m.index = limits.down === null ? 0 : 1
        m.error = ADVICE
        return
      }
      this.engine.setLimits(limits)
      this.savedLimits = limits
      this.say(m.slow ? 'Slow mode is on' : 'Speed limits changed')
      this.saveSettings()
      this.closeModal()
    } else if (way && key.name === 'backspace') m[way] = m[way].slice(0, -1)
    else if (way && key.ctrl && key.name === 'u') m[way] = ''
    else if (way && !key.ctrl && !key.meta && /^[\d.kmg]$/i.test(s ?? '') && m[way].length < 12) m[way] += s
  }

  // The box that asks how long to share: stop, until a goal, or always.
  openShare (entry) {
    const goal = entry.goal ?? this.engine.goal
    this.ui.modal = {
      type: 'share',
      entry,
      index: !entry.share ? 0 : !entry.goal ? 3 : entry.goal.ratio ? 1 : 2,
      ratio: goalText(goal?.ratio ? goal : { ratio: 1 }).slice(0, -1),
      hours: goalText(goal?.hours ? goal : { hours: 24 }).slice(0, -1)
    }
  }

  onShareKey (m, s, key) {
    const field = ['', 'ratio', 'hours', ''][m.index]
    m.error = null
    if (key.name === 'up') m.index = (m.index + 3) % 4
    else if (key.name === 'down' || key.name === 'tab') m.index = (m.index + 1) % 4
    else if (key.name === 'return') {
      let choice = { share: m.index > 0, goal: null }
      if (field) {
        const goal = readGoal(`${m[field]}${field === 'ratio' ? 'x' : 'h'}`)
        if (!goal) { m.error = 'Type a number above 0, such as 1 or 2.5'; return }
        choice = { share: true, goal }
      }
      const { entry } = m
      this.closeModal()
      this.attempt(this.engine.setShare(entry, choice).then(enough => {
        if (enough) this.say('It has already shared that much, so sharing stays off')
        else if (!entry.share) this.say(entry.status === 'done' ? 'Not sharing' : 'Stops sharing when it finishes')
        else this.say(`${['done', 'seeding'].includes(entry.status) ? 'Shares' : 'Will share after it finishes,'} ${goalWords(entry.goal)}`)
      }))
    } else if (field && key.name === 'backspace') m[field] = m[field].slice(0, -1)
    else if (field && key.ctrl && key.name === 'u') m[field] = ''
    else if (field && !key.ctrl && !key.meta && /^[\d.]$/.test(s ?? '') && m[field].length < 6) m[field] += s
  }

  // Moves the chosen one past its neighbour in what is shown. With a filter,
  // the ones it hides stay where they are.
  moveInLine (by) {
    const e = this.current
    if (!e) return
    if (!this.engine.move(e, by, this.shown)) return this.say(by < 0 ? 'Already first in the list' : 'Already last in the list')
    this.ui.index = this.shown.indexOf(e)
  }

  startNow (e) {
    const result = this.engine.startNow(e)
    if (this.shown.includes(e)) this.ui.index = this.shown.indexOf(e)
    if (result === 'finished') return this.say('This one is already finished')
    if (result === 'running') return this.say('This one is already downloading')
    if (result === 'choosing') return this.openFiles(e) // it starts once they are chosen
    if (result === 'waiting') {
      return this.say(e.status === 'metadata' ? `Starts as soon as its details arrive: ${e.name}` : `Starts in a moment: ${e.name}`)
    }
    if (result === 'started') this.say(`Starting now: ${e.name}`)
  }

  removeEntry (entry, deleteFiles) {
    this.attempt(this.engine.removeLater(entry, { deleteFiles }))
    const seconds = this.engine.undoFor
    const what = deleteFiles ? `Its files are deleted in ${seconds} seconds` : 'Its files stay'
    // The name goes last, because a long one is cut off.
    this.say(`Removed, press u to undo. ${what}: ${entry.name}`, false, seconds)
  }

  async undo () {
    const entry = await this.engine.undo()
    if (!entry) return this.say('Nothing to undo')
    this.select(entry)
    this.say(`Back in the list: ${entry.name}`)
  }

  reveal (e) {
    let target = this.engine.roots(e)[0] ?? e.dir
    if (!fs.existsSync(target)) target = e.dir
    if (!fs.existsSync(target)) return this.say('Nothing has been saved yet', true)
    const [cmd, args, options] = revealCommand(target)
    this.open(cmd, args, 'Could not open the folder', options)
  }

  // Starts another program, which stays open when this one closes.
  run (cmd, args, problem, options = {}) {
    const failed = () => { this.say(problem, true) }
    const child = spawn(cmd, args, { ...options, stdio: 'ignore', detached: true }).on('error', failed)
    // These say with their exit code that nothing could be opened.
    if (['open', 'xdg-open'].includes(cmd)) child.on('exit', code => { if (code) failed() })
    child.unref()
  }

  askPlay (entry) {
    if (entry.status === 'choosing') return this.openFiles(entry)
    if (!entry.files.length) return this.say('Still finding out what is in this torrent', true)
    const rows = entry.files.map((file, i) => ({ file, i })).filter(r => r.file.selected && playable(r.file.path))
    if (!rows.length) return this.say('No video or audio in this torrent', true)
    if (rows.length === 1) return this.attempt(this.play(entry, rows[0].i))
    this.ui.modal = { type: 'play', entry, rows, index: 0 }
  }

  async play (entry, index) {
    const name = path.basename(entry.files[index].path)
    const { file, url } = await this.engine.play(entry, index)
    if (file) {
      this.open(...openCommand(file), `No program could open ${name}`)
      return this.say(`Opening ${name}`)
    }
    const player = this.playerFor(url)
    if (!player) throw new Error('Install mpv or VLC to play this before it has finished')
    this.open(...player.command, `Could not start ${player.name}`)
    this.say(`Opening in ${player.name}, it starts when enough has arrived: ${name}`, false, 10)
  }

  // Some people expect downloads to go on in the background.
  askQuit () {
    const watching = this.engine.watching > 0
    if (!working(this.engine.entries) && !watching) return this.quit()
    this.ui.modal = { type: 'quit', watching }
  }

  async quit ({ background = false } = {}) {
    if (this.quitting) return
    this.quitting = true
    this.stop()
    await this.onQuit?.({ background })
  }
}
