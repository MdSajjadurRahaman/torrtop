// Makes dist/, the code that goes to npm. The packages are built in, because
// npm ignores "overrides" in an installed package: without this, people would
// get the ordinary web requests instead of the guarded ones in stubs/.
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'

const root = import.meta.dirname
const out = path.join(root, 'dist')
fs.rmSync(out, { recursive: true, force: true })

const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: ['src/cli.js'],
  outdir: 'dist',
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  metafile: true,
  logLevel: 'warning',
  // Native parts cannot be built in. The first two are dependencies of the
  // package. The others only make ws a little faster, and it works without.
  external: ['fs-native-extensions', 'utp-native', 'bufferutil', 'utf-8-validate'],
  banner: { js: "import { createRequire as requireFrom } from 'node:module'; const require = requireFrom(import.meta.url);" }
})

// The licenses ask that their text goes along with the code.
const packages = new Set(Object.keys(metafile.inputs)
  .map(file => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file)?.[1])
  .filter(Boolean))
const notices = [...packages].sort().map(dir => {
  const { name, version, license } = JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8'))
  const file = fs.readdirSync(path.join(root, dir)).find(f => /^(licen[cs]e|copying)/i.test(f))
  const text = file ? fs.readFileSync(path.join(root, dir, file), 'utf8').trim() : `License: ${license ?? 'see the package'}`
  return `${name} ${version}\n\n${text}\n`
})
fs.writeFileSync(path.join(out, 'LICENSES.txt'), notices.join(`\n${'-'.repeat(72)}\n\n`))
