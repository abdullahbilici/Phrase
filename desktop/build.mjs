import { execFileSync } from 'node:child_process'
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

// Use the same artwork for Finder and the running Dock tile.
if (process.platform === 'darwin')
  execFileSync('sips', [
    '-s',
    'format',
    'png',
    'Phrase.icns',
    '--out',
    'dist/Phrase.png',
  ])
