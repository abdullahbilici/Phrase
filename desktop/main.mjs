import { builtHost, hostName } from './native.mjs'
import {
  app,
  BrowserWindow,
  ipcMain,
  shell,
  systemPreferences,
  dialog,
  Menu,
} from 'electron'
import { formatArgs } from './shell-audio.ts'
import { hasMonoRig } from './shell-catalog.ts'
import { createMedia } from './media.mjs'
import { reamp } from './reamp.mjs'
import { constants } from 'node:fs'
import { startEngine } from '../bridge/host.mjs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import {
  open,
  lstat,
  writeFile,
  rename,
  unlink,
  mkdir,
  readdir,
} from 'node:fs/promises'
const page = join(app.getAppPath(), 'index.html')
const exe = app.isPackaged
  ? join(process.resourcesPath, hostName)
  : builtHost(join(app.getAppPath(), '../../build'))
const folder = join(app.getPath('userData'), 'Rigs')
const assets = join(app.getPath('userData'), 'Models')
const engine = (args = ['--offline']) =>
  startEngine(exe, [...args, '--assets', assets])
const profile = app.getPath('userData')
const media = createMedia(profile, undefined, (options) => reamp(exe, assets, options))
const background = new Set()
let outputReady = false
let switching = false
let host,
  last,
  dirty = false,
  closing = false,
  queue = Promise.resolve(),
  cpu = 0,
  stamp = 0
const request = async (command) => {
  const result = await host.request(command)
  if (!result.ok) throw Error(result.error)
  return result
}
const rigLimit = 8 * 1024 * 1024
const validId = (id) => typeof id === 'string' && /^[a-z0-9-]{1,60}$/.test(id)
async function ensureFolder() {
  await mkdir(folder, { recursive: true })
  if (!(await lstat(folder)).isDirectory()) throw Error('Invalid Rigs folder')
}
async function readRig(file) {
  const handle = await open(
    join(folder, file),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > rigLimit) throw Error('Invalid rig file')
    const bytes = Buffer.alloc(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      )
      if (!bytesRead) throw Error('Incomplete rig file')
      offset += bytesRead
    }
    return JSON.parse(bytes.toString('utf8'))
  } finally {
    await handle.close()
  }
}

function transportCommand(data) {
  const action = data?.action
  const command = { action }
  switch (action) {
    case 'load':
      if (typeof data.id !== 'string' || !data.id)
        throw Error('Choose a backing')
      return { action, id: data.id }
    case 'record':
      if (!validId(data.rigId) || typeof data.scene !== 'string')
        throw Error('Choose a rig and scene')
      if (Object.hasOwn(data, 'jam') || Object.hasOwn(data, 'offset')) {
        if (
          data.jam !== true ||
          !Number.isFinite(data.offset) ||
          data.offset < 0
        )
          throw Error('Invalid Jam recording position')
        command.jam = true
        command.offset = data.offset
      }
      return { ...command, rigId: data.rigId, scene: data.scene }
    case 'config':
      for (const [key, min, max] of [
        ['volume', 0, 1],
        ['clickVolume', 0, 1],
        ['loopVolume', 0, 1],
        ['beats', 1, 32],
        ['bpm', 20, 400],
      ]) {
        if (!Object.hasOwn(data, key)) continue
        const v = data[key]
        if (
          !Number.isFinite(v) ||
          v < min ||
          v > max ||
          (key === 'beats' && !Number.isInteger(v))
        )
          throw Error('Invalid ' + key)
        command[key] = v
      }
      for (const key of ['repeat', 'click']) {
        if (!Object.hasOwn(data, key)) continue
        if (typeof data[key] !== 'boolean') throw Error('Invalid ' + key)
        command[key] = data[key]
      }
      return command
    case 'loop':
      if (data.command === 'seek') {
        if (!Number.isFinite(data.seconds) || data.seconds < 0)
          throw Error('Invalid loop position')
        return { action, command: 'seek', seconds: data.seconds }
      }
      if (data.command === 'load') {
        if (typeof data.id !== 'string' || !data.id)
          throw Error('Choose a loop')
        return { action, command: 'load', id: data.id }
      }
      if (data.command === 'save') {
        if (
          typeof data.name !== 'string' ||
          !data.name.trim() ||
          typeof data.folder !== 'string'
        )
          throw Error('Choose a loop name and folder')
        return { action, command: 'save', name: data.name, folder: data.folder }
      }
      if (data.command === 'record' && data.bars !== undefined) {
        if (!Number.isInteger(data.bars) || data.bars < 1 || data.bars > 32)
          throw Error('Invalid loop length')
        return { action, command: 'record', bars: data.bars }
      }
      if (
        !['record', 'play', 'stop', 'overdub', 'clear', 'undo'].includes(
          data.command,
        )
      )
        throw Error('Invalid loop command')
      return { action, command: data.command }
    case 'seek':
      if (!Number.isFinite(data.seconds) || data.seconds < 0)
        throw Error('Invalid position')
      return { action, seconds: data.seconds }
    case 'unload':
    case 'play':
    case 'pause':
    case 'stop':
    case 'finish':
      return command
    default:
      throw Error('Invalid transport command')
  }
}

async function shutdown() {
  outputReady = false
  try {
    await media.close(request)
  } finally {
    // Interrupted takes can only be recovered once both WAV files are closed.
    await host.close()
    await media.reset()
  }
}

async function audioArgs(opts) {
  let args = ['--offline'],
    outputRate = 0
  if (opts) {
    const { input, output, channel, rate, block, pedal } = opts
    if (
      typeof input !== 'string' ||
      !input ||
      typeof output !== 'string' ||
      !Number.isFinite(opts.inputGain) ||
      !Number.isFinite(opts.outputGain) ||
      ![channel, rate, block].every((v) => Number.isInteger(v) && v > 0)
    )
      throw Error('Choose an audio input and format')
    const devices = await handlers.devices()
    const format = formatArgs(devices, opts)
    outputRate = format.outputRate
    if (
      process.platform === 'darwin' &&
      !(await systemPreferences.askForMediaAccess('microphone'))
    )
      throw Error('Allow microphone access in System Settings')
    args = [
      '--start-muted',
      '--input',
      input,
      '--channel',
      String(channel),
      ...format.args,
    ]
    if (pedal && input === 'NUX NGA-8BT') args.push('--nux-pedal')
  }
  return { args, outputRate }
}

const draftActions = new Set(['jamDraft', 'jamSave', 'jamDiscard'])
function libraryCommand(data) {
  const action = data?.action
  switch (action) {
    case 'jamDraft':
    case 'jamDiscard':
    case 'list':
    case 'state':
      return { action }
    case 'jamSave':
      if (
        typeof data.name !== 'string' ||
        !data.name.trim() ||
        typeof data.folder !== 'string'
      )
        throw Error('Choose a recording name and folder')
      return { action, name: data.name, folder: data.folder }
    case 'destination':
      return { action, name: data.name }
    case 'folder':
      return { action, name: data.name, parent: data.parent }
    case 'move':
      return { action, id: data.id, folder: data.folder }
    case 'favorite':
      return { action, id: data.id, value: data.value }
    case 'recent':
      return { action, id: data.id }
    case 'import':
      return { action, folder: data.folder }
    default:
      throw Error('Unknown library action')
  }
}

const independent = {
  library: (data) => media.library(libraryCommand(data)),
  readAudio: (data) => media.readAudio(data),
  saveAsset: (data) => media.saveAsset(data),
  exportAudio: (data) => media.exportAudio(data),
  reamp: (data) => reamp(exe, assets, data),
}
const handlers = {
  ...independent,
  transport(data) {
    if (!outputReady) throw Error('Start audio with an output device first')
    return media.transport(transportCommand(data), request)
  },
  async init() {
    const models = await host.catalog()
    const factory = {},
      errors = []
    for (const name of ['Clean', 'Rhythm', 'Lead'])
      factory[name] = await host.preset(name.toLowerCase())
    if (hasMonoRig(models)) factory.Mono = await host.preset('mono')
    else errors.push('Mono (missing NAM A2 or Cab IR)')
    last = await host.preset('clean')
    await ensureFolder()
    const saved = []
    for (const file of await readdir(folder)) {
      if (!file.endsWith('.json')) continue
      try {
        if (!validId(file.slice(0, -5))) {
          errors.push(file + ' (unsupported rig ID)')
          continue
        }
        const doc = await readRig(file)
        if (
          doc.version !== 1 ||
          !validId(doc.id) ||
          doc.id + '.json' !== file ||
          !doc.nodes?.length ||
          !doc.scenes?.[doc.active]
        )
          throw Error()
        saved.push(doc)
      } catch {
        errors.push(file)
      }
    }
    return { factory, saved, errors, models }
  },
  async modelsFolder() {
    await mkdir(assets, { recursive: true })
    const error = await shell.openPath(assets)
    if (error) throw Error(error)
  },
  async save(doc) {
    if (!validId(doc.id) || doc.version !== 1) throw Error('Invalid rig')
    await ensureFolder()
    const bytes = Buffer.from(JSON.stringify(doc, null, 2))
    if (bytes.length > rigLimit) throw Error('Rig exceeds 8 MB')
    const file = join(folder, doc.id + '.json'),
      temp = file + randomUUID()
    try {
      await writeFile(temp, bytes, { flag: 'wx' })
      await rename(temp, file)
    } finally {
      await unlink(temp).catch(() => {})
    }
  },
  async apply(rig) {
    last = await host.apply(rig)
  },
  async set({ id, param, value }) {
    last = await host.set(id, param, value)
  },
  dirty(v) {
    dirty = !!v
  },
  async devices() {
    return (await request({ op: 'devices' })).devices
  },
  monitor: ({ inputGain, outputGain, waves }) =>
    request({ op: 'monitor', waves, inputGain, outputGain }),
  preview: (id) => request({ op: 'preview', id }),
  async meters() {
    if (Date.now() - stamp > 1000) {
      stamp = Date.now()
      cpu = app.getAppMetrics().reduce((s, m) => s + m.cpu.percentCPUUsage, 0)
    }
    return { ...(await request({ op: 'meters' })), appCPU: cpu }
  },
  async audio(opts) {
    const previous = host
    switching = true
    try {
      // The renderer drops its running session even if preflight fails.
      // Never leave the previous output running without UI controls.
      let format
      try {
        format = await audioArgs(opts)
      } finally {
        await shutdown()
      }
      host = engine(format.args)
      await host.get()
      await host.apply(last)
      if (opts) {
        const m = await request({ op: 'meters' })
        if (
          !m.live ||
          m.rate !== opts.rate ||
          m.block !== opts.block ||
          (opts.output &&
            (m.outputRate !== format.outputRate || !(m.outputBlock > 0)))
        )
          throw Error('Device changed the selected audio format')
        await handlers.monitor(opts)
        outputReady = !!opts.output
      }
    } catch (e) {
      if (host !== previous) await host.close()
      host = engine()
      await host.apply(last)
      throw Error('Audio unavailable. ' + e.message)
    } finally {
      switching = false
    }
  },
}
if (!app.requestSingleInstanceLock()) app.quit()
else
  app.whenReady().then(async () => {
    await media.seedExercises().catch((error) => {
      console.error('Could not install starter exercises', error)
    })
    if (process.platform === 'darwin')
      app.dock.setIcon(join(app.getAppPath(), 'Phrase.png'))
    host = engine()
    const win = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 900,
      minHeight: 700,
      backgroundColor: '#17191d',
      webPreferences: {
        preload: join(app.getAppPath(), 'preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { label: 'Phrase', submenu: [{ role: 'quit' }] },
        { role: 'editMenu' },
        { role: 'windowMenu' },
      ]),
    )
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    for (const [key, fn] of Object.entries(handlers))
      ipcMain.handle(key, (ev, data) => {
        if (
          closing ||
          ev.senderFrame !== win.webContents.mainFrame ||
          ev.senderFrame.url !== pathToFileURL(page).href
        )
          throw Error('Invalid request')
        if (key === 'dirty' || (key === 'meters' && !switching)) return fn(data)
        // Draft reads and writes must follow any pending finish or device reset.
        const draft = key === 'library' && draftActions.has(data?.action)
        if (!draft && Object.hasOwn(independent, key)) {
          const job = Promise.resolve().then(() => fn(data))
          background.add(job)
          return job.finally(() => background.delete(job))
        }
        const task = queue.then(() => fn(data))
        queue = task.catch(() => {})
        return task
      })
    let checking
    function confirmClose(unresponsive = false) {
      clearTimeout(checking)
      checking = undefined
      if (
        (dirty || unresponsive) &&
        dialog.showMessageBoxSync(win, {
          message: unresponsive
            ? 'Phrase cannot verify unsaved changes. Quit anyway?'
            : 'Discard unsaved changes?',
          buttons: ['Cancel', 'Discard'],
          cancelId: 0,
          defaultId: 0,
        }) !== 1
      )
        return
      closing = true
      win.hide()
      Promise.allSettled([queue.then(shutdown), ...background]).then(
        (results) => {
          for (const result of results)
            if (result.status === 'rejected')
              dialog.showErrorBox(
                'Phrase could not complete an operation',
                String(result.reason),
              )
          win.destroy()
          app.quit()
        },
      )
    }
    ipcMain.on('edits-checked', (ev) => {
      if (checking && ev.senderFrame === win.webContents.mainFrame)
        confirmClose()
    })
    win.on('close', (e) => {
      e.preventDefault()
      if (closing || checking) return
      checking = setTimeout(() => confirmClose(true), 3000)
      if (!win.webContents.isCrashed()) win.webContents.send('check-edits')
    })
    win.loadFile(page)
  })
