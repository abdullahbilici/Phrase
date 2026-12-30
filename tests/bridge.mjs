import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { startEngine } from '../bridge/host.mjs'

const dir = await mkdtemp(join(tmpdir(), 'phrase-test-'))
const file = join(dir, 'test.rig.json')
const bad = startEngine(process.argv[2], ['--offline', '--block', '13'])
await assert.rejects(bad.get(), /Invalid duration or block size/)
assert.equal(await bad.close(), 1)
const host = startEngine(process.argv[2])
try {
  assert.ok((await host.catalog()).some(m => m.id === 'chorus'))
  const clean = await host.get()
  const mono = await host.preset('mono')
  assert.deepEqual(mono.nodes.map(n => n.model), ['nam-a2','cab-ir'])
  for (const [id,param] of [['amp','gain'],['cab','level']]) {
    const probe = () => host.request({op:'preview',id})
    const before = await probe()
    await host.set(id,param,-6)
    const after = await probe()
    assert.equal(after.ok,true)
    assert.notDeepEqual(before.output,after.output)
  }
  await host.apply(clean)
  assert.equal((await host.request({op:'meters'})).live,false)
  assert.equal((await host.request({op:'monitor',waves:true,inputGain:12,outputGain:-6})).ok,true)
  for(const invalid of [{waves:1},{inputGain:13},{outputGain:1}])
    assert.equal((await host.request({op:'monitor',...invalid})).ok,false)
  for(const model of await host.catalog()){
    await host.apply({version:1,output:'fx',nodes:[{id:'fx',model:model.id,a:'input'}]})
    const probe=()=>host.request({op:'preview',id:'fx'})
    const result=await probe()
    assert.equal(result.ok,true,model.id)
    assert.ok(result.x.length>100)
    for(const values of [result.input,result.output,result.x]){
      assert.equal(values.length,result.x.length)
      assert.ok(values.every(Number.isFinite))
    }
    if(model.id==='soft-overdrive'){
      await host.set('fx','drive',30)
      assert.notDeepEqual((await probe()).output,result.output)
    }
  }
  const rig = {
    version: 1, output: 'sum',
    nodes: [
      { id: 'sum', model: 'mixer', a: 'a', b: 'b', balance: 0.25 },
      { id: 'a', model: 'chorus', a: 'fork', params: { mix: 20 }, bypass: true },
      { id: 'b', model: 'chorus', a: 'fork', params: { mix: 30 }, mute: true },
      { id: 'fork', model: 'splitter', a: 'input' },
    ],
  }
  assert.deepEqual(await host.apply(rig), rig)
  const changed = await host.set('b', 'mix', 55)
  assert.equal(changed.nodes[1].params.mix,20)
  assert.equal(changed.nodes[2].params.mix,55)
  await host.save(file)
  await host.preset('lead')
  assert.deepEqual(await host.load(file), changed)
  for (const edit of [{ a:'sum' }, { a:'unknown' }, { model:'missing' }, { id:'a' }]) {
    const invalid = structuredClone(changed)
    Object.assign(invalid.nodes[2],edit)
    await assert.rejects(host.apply(invalid))
  }
  await assert.rejects(host.set('b','mix',200))
  await assert.rejects(host.apply({ ...rig, version: 2 }))
  await writeFile(file, '{broken')
  await assert.rejects(host.load(file))
  assert.deepEqual(await host.get(), changed)
  assert.deepEqual(await host.apply(clean),clean)
  await host.apply({ version: 1, nodes: [], output: 'input' })

  // Relocate only the host. Broken entries must not disable unrelated models
  // or let the manifest read arbitrary files outside its own directory.
  const exe = join(dir, basename(process.argv[2]))
  const folder = join(dir, 'Models')
  const manifest = join(folder, 'catalog.json')
  const sample = join(dirname(process.argv[2]), 'Models', 'guitar_amp.wav')
  await copyFile(process.argv[2], exe)
  await mkdir(folder)
  await copyFile(sample, join(dir, 'outside.wav'))
  await copyFile(sample, join(folder, 'test.wav'))
  await writeFile(join(folder, 'broken.nam'), '{')
  async function relocatedCatalog(data) {
    await writeFile(manifest, data)
    const relocated = startEngine(exe)
    try {
      return await relocated.catalog()
    } finally {
      assert.equal(await relocated.close(), 0)
    }
  }
  // Launch arguments must retain paths outside the Windows ANSI code page.
  const assets = join(dir, 'Ölçüm 音')
  await mkdir(assets)
  await copyFile(sample, join(assets, 'test.wav'))
  const custom = startEngine(process.argv[2], ['--offline', '--assets', assets])
  try {
    assert.ok((await custom.catalog()).some(m => m.id.startsWith('user-') && m.name === 'IR test'))
  } finally {
    assert.equal(await custom.close(), 0)
  }
  const base = await relocatedCatalog('{')
  assert.ok(base.some(m => m.id === 'chorus'))
  assert.ok(!base.some(m => ['nam-a2', 'cab-ir'].includes(m.id)))
  const entry = { id: 'test-cab', name: 'Example', file: 'test.wav' }
  assert.deepEqual(await relocatedCatalog(JSON.stringify([entry]).padEnd(65537)), base)
  assert.deepEqual(await relocatedCatalog(JSON.stringify(Array(129).fill(entry))), base)
  const loaded = await relocatedCatalog(JSON.stringify([
    null, { ...entry, id: 'bad', file: 'broken.nam' },
    { ...entry, id: 'outside', file: '../outside.wav' },
    { ...entry, id: 'chorus' }, { ...entry, id: 'splitter' },
    { ...entry, id: 'user-1' }, entry, { ...entry, name: 'Duplicate' },
  ]))
  assert.deepEqual(loaded.slice(0, base.length), base)
  assert.deepEqual(loaded.slice(base.length).map(m => m.name), ['Example'])
} finally {
  const code = await host.close()
  await rm(dir,{ recursive:true, force:true })
  assert.equal(code,0)
}
