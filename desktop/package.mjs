import 'electron'
import { execFileSync } from 'node:child_process'
import {
  readFileSync,
  mkdirSync,
  renameSync,
  copyFileSync,
  unlinkSync,
} from 'node:fs'
const { version } = JSON.parse(readFileSync('dist/package.json', 'utf8'))
const stock = '../build/Models/'
const catalog = JSON.parse(readFileSync(stock + 'catalog.json', 'utf8'))
for (const { file } of catalog) {
  if (typeof file !== 'string' || !/^[^/\\]+\.(nam|wav)$/i.test(file))
    throw Error('Invalid model filename')
}
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' })
const app = process.argv[2] ?? 'release/Phrase.app',
  c = app + '/Contents/',
  r = c + 'Resources/',
  plist = c + 'Info.plist'
mkdirSync('release', { recursive: true })
run('ditto', 'node_modules/electron/dist/Electron.app', app)
renameSync(c + 'MacOS/Electron', c + 'MacOS/Phrase')
for (const [k, v] of Object.entries({
  CFBundleExecutable: 'Phrase',
  CFBundleIconFile: 'Phrase.icns',
  CFBundleVersion: version,
  CFBundleName: 'Phrase',
  CFBundleDisplayName: 'Phrase',
  CFBundleIdentifier: 'audio.phrase.desktop',
  CFBundleShortVersionString: version,
  NSMicrophoneUsageDescription:
    'Phrase uses the selected audio input to process your guitar and show tuning.',
}))
  run('plutil', '-replace', k, '-string', v, plist)
mkdirSync(r + 'app', { recursive: true })
for (const file of [
  'package.json',
  'index.html',
  'exercises.json',
  'main.mjs',
  'preload.cjs',
  'ui.js',
  'Phrase.png',
  'ribbon.css',
])
  copyFileSync('dist/' + file, r + 'app/' + file)
for (const file of ['NAM-LICENSE.txt', 'Eigen-LICENSE.txt', 'JUCE-LICENSE.md'])
  copyFileSync('../build/' + file, r + file)
// Ship only factory assets. User imports stay in the profile.
mkdirSync(r + 'Models', { recursive: true })
for (const file of ['catalog.json', ...catalog.map((m) => m.file)])
  copyFileSync(stock + file, r + 'Models/' + file)
copyFileSync('Phrase.icns', r + 'Phrase.icns')
unlinkSync(r + 'electron.icns')
// Replace the executable inode so macOS never reuses the previous code signature.
copyFileSync('../build/phrase_live', r + 'phrase_live.next')
renameSync(r + 'phrase_live.next', r + 'phrase_live')
run('codesign', '--force', '--deep', '--sign', '-', app)
run('codesign', '--verify', '--deep', '--strict', app)
run(r + 'phrase_live', '--self-test')
