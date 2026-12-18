// Which files can be played, and with what program.
import { existsSync } from 'node:fs'
import path from 'node:path'

const TYPES = {
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime',
  avi: 'video/x-msvideo', mpg: 'video/mpeg', mpeg: 'video/mpeg', ts: 'video/mp2t', m2ts: 'video/mp2t',
  wmv: 'video/x-ms-wmv', flv: 'video/x-flv', ogv: 'video/ogg',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
  ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav'
}
const BROWSER = ['mp4', 'm4v', 'webm', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wav']
const extension = name => /\.([^.\\/]+)$/.exec(name)?.[1].toLowerCase()

export const mediaType = name => TYPES[extension(name)] ?? 'application/octet-stream'
export const playable = name => Object.hasOwn(TYPES, extension(name) ?? '')

/** Opens a file or address in the program that the system uses for it. */
export function openCommand (target, platform = process.platform) {
  if (platform === 'darwin') return ['open', [target]]
  if (platform === 'win32') return [`${process.env.SystemRoot ?? 'C:\\Windows'}\\explorer.exe`, [target]]
  return ['xdg-open', [target]]
}

/** Finds a program that can play an address: { name, command: [program, args] }, or null. */
export function playerFor (url, { platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix
  // Only full paths: a program in the current folder could be anything.
  const folders = (env.PATH ?? env.Path ?? '').split(p.delimiter).filter(f => p.isAbsolute(f))
  const exe = platform === 'win32' ? '.exe' : ''
  const places = name => folders.map(f => p.join(f, name + exe))
  const apps = platform === 'darwin' ? ['/Applications', ...(env.HOME ? [p.join(env.HOME, 'Applications')] : [])] : []
  const programs = platform === 'win32' ? [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean) : []
  const players = [
    ['mpv', [...places('mpv'), ...apps.map(a => `${a}/mpv.app/Contents/MacOS/mpv`)], ['--force-window=yes']], // else music has no controls
    ['IINA', apps.map(a => `${a}/IINA.app/Contents/MacOS/iina-cli`), ['--no-stdin']], // else it plays its input, which is empty
    ['VLC', [...places('vlc'), ...apps.map(a => `${a}/VLC.app/Contents/MacOS/VLC`), ...programs.map(f => p.join(f, 'VideoLAN', 'VLC', 'vlc.exe'))], []]
  ]
  for (const [name, where, args] of players) {
    const program = where.find(exists)
    if (program) return { name, command: [program, [...args, url]] }
  }
  return BROWSER.includes(extension(url)) ? { name: 'your browser', command: openCommand(url, platform) } : null
}
