import { build } from 'esbuild'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
await build({
  entryPoints: ['main.mjs'],
  bundle: true,
  platform: 'node',
  external: ['electron'],
  format: 'esm',
  outfile: 'dist/main.mjs',
})
await build({
  entryPoints: ['ui.tsx'],
  bundle: true,
  minify: true,
  outfile: 'dist/ui.js',
})
const styles = [
  'ribbon',
  'jam',
  'studio',
  'tools',
  'practice',
  'library',
  'shell',
]
writeFileSync(
  'dist/ribbon.css',
  styles.map((name) => readFileSync(name + '.css', 'utf8')).join('\n'),
)
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
for (const file of ['preload.cjs', 'index.html', 'exercises.json'])
  copyFileSync(file, 'dist/' + file)
writeFileSync(
  'dist/package.json',
  JSON.stringify({ name: 'Phrase', main: 'main.mjs', version }),
)

// The ic09 chunk is the native 512px PNG, also usable on Windows/Linux.
const icon = readFileSync('Phrase.icns')
for (let i = 8; i + 8 <= icon.length;) {
  const bytes = icon.readUInt32BE(i + 4)
  if (bytes < 8 || i + bytes > icon.length) break
  if (icon.toString('ascii', i, i + 4) === 'ic09') {
    writeFileSync('dist/Phrase.png', icon.subarray(i + 8, i + bytes))
    break
  }
  i += bytes
}
