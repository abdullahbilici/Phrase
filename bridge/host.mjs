import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { rigClient } from './client.mjs'

// Keep process and file access in the trusted desktop host.
export function startEngine(executable, args = ['--offline']) {
  const child = spawn(executable, ['--bridge', ...args], { stdio: ['pipe', 'pipe', 'pipe'] })
  let diagnostic = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', chunk => {
    diagnostic = (diagnostic + chunk).slice(-2048)
  })
  const lines = createInterface({ input: child.stdout })
  const pending = []
  let failure
  function fail(error) {
    failure = error
    for (const item of pending.splice(0)) item.reject(error)
  }
  child.on('error', fail)
  child.stdin.on('error', fail)
  const closed = new Promise(resolve => child.once('close', (code, signal) => {
    const reason = diagnostic.trim().split('\n').at(-1)
    fail(new Error(code && reason && !reason.includes('Ctrl+C to stop')
      ? reason : 'Audio host closed (' + (signal || code) + ')'))
    resolve(code)
  }))
  lines.on('line', line => {
    const item = pending.shift()
    if (!item) return
    try { item.resolve(JSON.parse(line)) } catch (error) { item.reject(error) }
  })
  const request = command => new Promise((resolve, reject) => {
    if (failure) return reject(failure)
    const line = JSON.stringify(command) + '\n'
    if (Buffer.byteLength(line) > 1024 * 1024) return reject(new Error('Command too large'))
    pending.push({ resolve, reject })
    child.stdin.write(line)
  })
  const client = rigClient(request)
  return {
    ...client,
    request,
    async save(path) {
      const json = await client.serialize()
      const temp = path + '.' + randomUUID() + '.tmp'
      try {
        await writeFile(temp, json, { flag: 'wx' })
        await rename(temp, path)
      } catch (error) {
        await unlink(temp).catch(() => {})
        throw error
      }
    },
    async load(path) { return client.restore(await readFile(path, 'utf8')) },
    close() { child.stdin.end(); return closed },
  }
}
