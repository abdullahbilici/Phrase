import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { startEngine } from '../bridge/host.mjs'
import { hasMonoRig } from './shell-catalog.ts'

test('Factory Mono needs both files beside the host and preserves same-name user imports', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'Phrase stock ü-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const build = fileURLToPath(new URL('../build/', import.meta.url))
  const executable = join(root, 'phrase_live')
  const stock = join(root, 'Models')
  const profile = join(root, 'User Models')
  await copyFile(join(build, 'phrase_live'), executable)
  await mkdir(profile)
  const wav = 'guitar_amp.wav'
  const response = join(build, 'Models', wav)
  const userFile = join(profile, wav)
  await copyFile(response, userFile)

  async function inspect(expectedMono) {
    const host = startEngine(executable, ['--offline', '--assets', profile])
    try {
      const models = await host.catalog()
      assert.equal(hasMonoRig(models), expectedMono)
      assert.ok((await host.preset('clean')).nodes.length)
      if (expectedMono) {
        const mono = await host.preset('mono')
        assert.deepEqual(
          mono.nodes.map((n) => n.model),
          ['nam-a2', 'cab-ir'],
        )
        await host.apply(mono)
      }
      const user = models.find((m) => m.id.startsWith('user-'))
      assert.equal(user?.category, 'cabinet')
      return user.id
    } finally {
      await host.close()
    }
  }
  const userId = await inspect(false)
  await mkdir(stock)
  await copyFile(
    join(build, 'Models', 'catalog.json'),
    join(stock, 'catalog.json'),
  )
  await copyFile(join(build, 'Models', 'A2.nam'), join(stock, 'A2.nam'))
  assert.equal(await inspect(false), userId)
  await copyFile(response, join(stock, wav))
  assert.equal(await inspect(true), userId)
  assert.deepEqual(await readFile(userFile), await readFile(response))
})
