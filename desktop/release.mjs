// Build on the target OS. Never overwrite a user's running Phrase.app.
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { builtHost, hostName } from './native.mjs'
import 'electron'

const mac = process.platform === 'darwin'
const win = process.platform === 'win32'
const suffix = {
  darwin: 'macos-arm64.dmg',
  win32: 'windows-x64.exe',
  linux: 'linux-x64.AppImage',
}[process.platform]
if (!suffix || process.arch !== (mac ? 'arm64' : 'x64'))
  throw Error('Unsupported release platform')
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const version = json('dist/package.json').version
const artifactName = 'Phrase-' + version + '-' + suffix
const artifact = resolve('release', artifactName)
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' })
mkdirSync('release', { recursive: true })
if (mac) {
  const stage = mkdtempSync(join(tmpdir(), 'phrase-dmg-'))
  try {
    run(process.execPath, 'package.mjs', join(stage, 'Phrase.app'))
    symlinkSync('/Applications', join(stage, 'Applications'))
    run(
      'hdiutil',
      'create',
      '-ov',
      '-volname',
      'Phrase',
      '-srcfolder',
      stage,
      '-format',
      'UDZO',
      artifact,
    )
    run('hdiutil', 'verify', artifact)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
} else {
  const {
    default: { build, Platform, Arch },
  } = await import('electron-builder')
  const models = join(dirname(builtHost()), 'Models')
  const files = json(join(models, 'catalog.json')).map(({ file }) => file)
  if (
    !files.every(
      (file) => typeof file === 'string' && /^[^/\\]+\.(nam|wav)$/i.test(file),
    )
  )
    throw Error('Invalid stock model filename')
  const target = win ? Platform.WINDOWS : Platform.LINUX
  await build({
    targets: target.createTarget(win ? 'nsis' : 'AppImage', Arch.x64),
    publish: 'never',
    config: {
      appId: 'audio.phrase.desktop',
      productName: 'Phrase',
      artifactName,
      electronVersion: json('node_modules/electron/package.json').version,
      electronDist: resolve('node_modules/electron/dist'),
      directories: { app: 'dist', output: 'release' },
      files: [
        'index.html',
        'main.mjs',
        'preload.cjs',
        'ui.js',
        'Phrase.png',
        'ribbon.css',
        'exercises.json',
        'package.json',
      ],
      npmRebuild: false,
      extraResources: [
        { from: builtHost(), to: hostName },
        { from: models, to: 'Models', filter: ['catalog.json', ...files] },
        ...['NAM-LICENSE.txt', 'Eigen-LICENSE.txt', 'JUCE-LICENSE.md'].map(
          (name) => ({ from: resolve('../build', name), to: name }),
        ),
      ],
      win: { icon: 'dist/Phrase.png' },
      linux: { icon: 'dist/Phrase.png', category: 'AudioVideo' },
    },
  })
  const resources = resolve(
    'release',
    win ? 'win-unpacked' : 'linux-unpacked',
    'resources',
  )
  run(join(resources, hostName), '--self-test')
}
if (!statSync(artifact).size) throw Error('Empty release artifact')
console.log('Built', artifactName)
