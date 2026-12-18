import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { freeSpace, revealCommand } from './system.js'
import { THEME_NAMES } from './theme.js'
import { render } from './view.js'

const ENTER = '\x1b[?1049h\x1b[?25l\x1b[?2004h'
const LEAVE = '\x1b[?2004l\x1b[?25h\x1b[?1049l\x1b[0m'

/** Keyboard handling and the draw loop. Everything visible comes from view.js. */
export class App {
  constructor (engine, { settingsFile, inbox }) {
    this.engine = engine
    this.settingsFile = settingsFile
    this.inbox = inbox
    this.ui = {
      theme: THEME_NAMES[0], time: 0, entries: engine.entries, dir: engine.dir, index: 0, top: 0,
      details: false, modal: null, toast: null, history: [], pieces: e => this.pieces(e)
    }
    try {
      const { theme } = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
      if (THEME_NAMES.includes(theme)) this.ui.theme = theme
    } catch {}
    this.screen = []
    this.paste = null
    this.burst = null
  }

  get current () { return this.engine.entries[this.ui.index] }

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
    this.engine.on('finished', e => { stdout.write('\x07'); this.say(`Finished: ${e.name}`) })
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
    ui.index = Math.max(0, Math.min(ui.index, ui.entries.length - 1))
    if (ui.toast && ui.toast.until < ui.time) ui.toast = null
    for (const e of ui.entries) e.eta = this.engine.eta(e)
    const lines = render(ui, process.stdout.columns || 80, process.stdout.rows || 24)
    let out = ''
    lines.forEach((line, i) => { if (line !== this.screen[i]) out += `\x1b[${i + 1};1H${line}` })
    this.screen = lines
    // The wrapper asks the terminal to show the whole frame at once.
    if (out) process.stdout.write(`\x1b[?2026h${out}\x1b[?2026l`)
  }

  say (text, bad = false) { this.ui.toast = { text, bad, until: this.ui.time + 5 } }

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
        if (entry) this.ui.index = this.engine.entries.indexOf(entry)
      } catch (err) {
        failed.push(item)
        problem ??= err.message
      }
    }
    if (!failed.length) return
    const message = items.length === 1 ? problem : `${failed.length} of ${items.length} not added. ${problem}`
    throw Object.assign(new Error(message), { failed })
  }

  // Links handed over by a second "torrent <link>" command.
  readInbox () {
    let names = []
    try { names = fs.readdirSync(this.inbox).filter(n => n.endsWith('.txt')) } catch { return }
    for (const name of names) {
      const file = path.join(this.inbox, name)
      try {
        const text = fs.readFileSync(file, 'utf8')
        fs.rmSync(file)
        // The other command sends its links together with its own options.
        let message
        try { message = JSON.parse(text) } catch {}
        if (!Array.isArray(message?.items)) message = { items: text } // plain lines, as older versions sent
        const { items, ...options } = message
        this.attempt(this.addAll(items, options))
      } catch {}
    }
  }

  openFiles (entry) {
    if (this.ui.modal) return
    if (!entry.files.length) return this.say('Still finding out what is in this torrent', true)
    const rows = entry.files.map((file, i) => ({ file, i, on: file.selected })).filter(r => !r.file.padding)
    this.showSpace({ type: 'files', entry, rows, index: 0 })
  }

  openWhy (entry) {
    this.engine.review(entry)
    this.showSpace({ type: 'why', entry })
  }

  // Opens a box that also tells how much space is free.
  showSpace (modal) {
    this.ui.modal = modal
    freeSpace(modal.entry.dir).then(free => { modal.free = free }, () => {}) // unknown: shown without it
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
    if (m?.type === 'add') { m.text += text.replace(/[\r\n]+$/, ''); m.error = null } else if (!m && text.trim()) this.attempt(this.addAll(text))
  }

  onKey (s, key) {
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

    const e = this.current
    switch (key.name) {
      case 'up': case 'k': this.ui.index--; return
      case 'down': case 'j': this.ui.index++; return
      case 'q': return this.quit()
      case 'a': this.ui.modal = { type: 'add', text: '' }; return
      case 't': {
        this.ui.theme = THEME_NAMES[(THEME_NAMES.indexOf(this.ui.theme) + 1) % THEME_NAMES.length]
        this.say(`Colours: ${this.ui.theme}`)
        try { fs.writeFileSync(this.settingsFile, JSON.stringify({ theme: this.ui.theme })) } catch {}
        return
      }
    }
    if (s === '?' || s === 'h') { this.ui.modal = { type: 'help', top: 0 }; return }
    if (!e) return
    switch (key.name) {
      case 'return': if (e.status === 'choosing') this.openFiles(e); else this.ui.details = !this.ui.details; return
      case 'escape': this.ui.details = false; return
      case 'p': case 'space':
        if (e.status === 'choosing') this.openFiles(e)
        else if (['paused', 'error'].includes(e.status)) this.engine.resume(e)
        else if (e.status === 'done') this.say('This one is already finished')
        else this.attempt(this.engine.pause(e))
        return
      case 'f': return this.openFiles(e)
      case 'w': return this.openWhy(e)
      case 's':
        this.attempt(this.engine.toggleShare(e))
        this.say(e.share ? 'Will keep sharing after it finishes' : 'Stops sharing when it finishes')
        return
      case 'o': return this.reveal(e)
      case 'r': case 'x': case 'delete': case 'backspace': this.ui.modal = { type: 'remove', entry: e, index: 0 }
    }
  }

  onModalKey (s, key) {
    const m = this.ui.modal
    if (key.name === 'escape') return this.closeModal()
    const move = n => { const len = m.rows?.length ?? 3; m.index = (m.index + n + len) % len }
    if (m.type === 'help') {
      if (key.name === 'up' || key.name === 'k') m.top-- // view.js keeps it in range
      else if (key.name === 'down' || key.name === 'j') m.top++
      else this.closeModal()
      return
    }
    if (m.type === 'why') return this.closeModal()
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
    if (key.name === 'up' || key.name === 'k') return move(-1)
    if (key.name === 'down' || key.name === 'j') return move(1)
    if (m.type === 'files') {
      m.error = null
      if (key.name === 'space') m.rows[m.index].on = !m.rows[m.index].on
      else if (key.name === 'a') {
        const on = !m.rows.every(r => r.on)
        for (const r of m.rows) r.on = on
      } else if (key.name === 'return') {
        if (!m.rows.some(r => r.on)) { m.error = 'Tick at least one file'; return }
        const chosen = m.entry.files.map(() => false)
        for (const r of m.rows) chosen[r.i] = r.on
        this.attempt(this.engine.choose(m.entry, chosen))
        this.closeModal()
      }
      return
    }
    if (key.name === 'return') {
      if (m.index < 2) this.attempt(this.engine.remove(m.entry, { deleteFiles: m.index === 1 }))
      this.closeModal()
    }
  }

  reveal (e) {
    let target = this.engine.roots(e)[0] ?? e.dir
    if (!fs.existsSync(target)) target = e.dir
    if (!fs.existsSync(target)) return this.say('Nothing has been saved yet', true)
    const [cmd, args, options] = revealCommand(target)
    spawn(cmd, args, { ...options, stdio: 'ignore', detached: true }).on('error', () => this.say('Could not open the folder', true)).unref()
  }

  async quit () {
    if (this.quitting) return
    this.quitting = true
    this.stop()
    await this.onQuit?.()
  }
}
