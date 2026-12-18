import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { promisify } from 'node:util'

const run = promisify(execFile)

/**
 * Marks files as downloaded, the way browsers do, so macOS and Windows check
 * apps and installers before they open for the first time.
 */
export async function quarantine (paths) {
  const files = paths.filter(p => fs.existsSync(p))
  if (process.platform === 'win32') {
    for (const file of files) await fs.promises.writeFile(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n')
  }
  if (process.platform !== 'darwin') return
  const time = Math.floor(Date.now() / 1000).toString(16).padStart(8, '0')
  for (let i = 0; i < files.length; i += 100) {
    await run('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0081;${time};torrent-tui;`, ...files.slice(i, i + 100)])
  }
}
