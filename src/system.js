// Everything that differs between macOS, Linux and Windows.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const windows = process.platform === 'win32'
// Full paths, because Windows looks in the current folder first.
const root = process.env.SystemRoot ?? 'C:\\Windows'
const powershell = `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`

export function expandHome (p) {
  return p === '~' || p.startsWith('~/') || (windows && p.startsWith('~\\')) ? path.join(os.homedir(), p.slice(1)) : p
}

/** The other way round, for showing a path. */
export function shortPath (p) {
  const home = os.homedir()
  return p === home ? '~' : inside(home, p) ? path.join('~', path.relative(home, p)) : p
}

/** Says why nothing can be saved in a folder, or null. It need not exist yet. */
export function folderProblem (dir) {
  try {
    if (!fs.statSync(dir).isDirectory()) return `${path.basename(dir)} is a file, not a folder`
    fs.accessSync(dir, fs.constants.W_OK)
    return null
  } catch (err) {
    const parent = path.dirname(dir)
    // Below a file, some systems say ENOTDIR and Windows says ENOENT.
    if (['ENOENT', 'ENOTDIR'].includes(err.code) && parent !== dir) return folderProblem(parent)
    if (['EACCES', 'EPERM', 'EROFS'].includes(err.code)) return `No permission to save in ${shortPath(dir)}`
    return `Cannot use ${shortPath(dir)} (${err.code ?? err.message})`
  }
}

/** True when `file` is inside `dir`. Both must be absolute. */
export function inside (dir, file) {
  return file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep)
}

/** True when that process is alive and its command line matches. */
export function isRunning (pid, pattern) {
  try { process.kill(pid, 0) } catch (err) { if (err.code !== 'EPERM') return false }
  const [cmd, args] = windows
    ? [powershell, ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}').CommandLine`]]
    : ['ps', ['-p', String(pid), '-o', 'command=']]
  try {
    return pattern.test(execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }))
  } catch {
    // PowerShell can be blocked. Two copies could overwrite each other's
    // progress, so assume that the living process is ours.
    return windows
  }
}

/** The command that shows a file in the file manager, for spawn(). */
export function revealCommand (target, platform = process.platform) {
  if (platform === 'darwin') return ['open', ['-R', target], {}]
  // Explorer wants quotes around the path only, which Node would not do.
  if (platform === 'win32') return [`${root}\\explorer.exe`, [`/select,"${target}"`], { windowsVerbatimArguments: true }]
  return ['xdg-open', [path.dirname(target)], {}]
}

/** What people call the program that revealCommand opens. */
export function fileManager (platform = process.platform) {
  return { darwin: 'Finder', win32: 'File Explorer' }[platform] ?? 'your file manager'
}

/** Bytes that can still be written to the disk that holds, or will hold, `dir`. */
export async function freeSpace (dir) {
  try {
    const { bavail, bsize, frsize } = await fs.promises.statfs(dir)
    return bavail * (frsize ?? bsize)
  } catch (err) {
    // The folder is only made when the download starts: ask about its parent.
    const parent = path.dirname(dir)
    if (err.code !== 'ENOENT' || parent === dir) throw err
    return freeSpace(parent)
  }
}

/**
 * Windows forbids some names and quietly changes others: "a:b" is a hidden part
 * of "a", "plan." becomes "plan" and "nul.txt" is a device. Replace those.
 */
export function safePath (p, isWindows = windows) {
  if (!isWindows) return p
  return p.split(/[\\/]/).map(part => {
    if (part === '' || part === '.' || part === '..') return part
    const name = part.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]$/, '_')
    return /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9\u00b9\u00b2\u00b3]) *(\.|$)/i.test(name) ? `_${name}` : name
  }).join('\\')
}

/** Replaces a file in one step, so a crash or power cut cannot leave half of it. */
export function writeAtomic (file, data) {
  const tmp = `${file}.tmp`
  const fd = fs.openSync(tmp, 'w', 0o600)
  try {
    fs.writeFileSync(fd, data)
    // Without this, a power cut can leave the new name on an empty file.
    fs.fsyncSync(fd)
  } finally { fs.closeSync(fd) }
  for (let tries = 0; ; tries++) {
    try { return fs.renameSync(tmp, file) } catch (err) {
      // Virus scanners on Windows hold new files open for a moment.
      if (!windows || tries === 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
  }
}
