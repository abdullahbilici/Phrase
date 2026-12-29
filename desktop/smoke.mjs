import {
  checkPractice,
  checkPracticeFinish,
  checkJamRecording,
  checkLivePitch,
  reopenLibrary,
  checkStudio,
  checkMix,
  checkJam,
  closeAudio,
  navigate,
  seedAudio,
  checkSources,
  checkTools,
  checkLibrary,
  chooseRig,
  libraryItem,
} from './smoke-v2.mjs'
import { drawSignal } from './signal.ts'
import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import {
  mkdir,
  readFile,
  writeFile,
  mkdtemp,
  rm,
  realpath,
} from 'node:fs/promises'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
const pageErrors = []
const folder = await mkdtemp(tmpdir() + '/phrase-smoke-')
let app
const rigReset = (page) =>
  page.locator('.title').getByRole('button', { name: 'Reset', exact: true })
const dev = process.env.PHRASE_DEV === '1'
async function checkInput(page) {
  await page.locator('.node.selected[data-id="input"]').waitFor()
  assert.equal(await page.locator('#desk h2').innerText(), 'Guitar In')
}
async function launch() {
  app = await _electron.launch({
    executablePath: dev
      ? resolve(
          'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron',
        )
      : resolve('release/Phrase.app/Contents/MacOS/Phrase'),
    args: [
      '--mute-audio',
      '--user-data-dir=' + folder,
      ...(dev ? [resolve('dist')] : []),
    ],
    timeout: 10000,
  })
  assert.equal(
    await app.evaluate(({ app }) => app.getPath('userData')),
    await realpath(folder),
  )
  const p = await app.firstWindow()
  const icon = await app.evaluate(async ({ app, nativeImage }) => {
    const logo = nativeImage.createFromPath(app.getAppPath() + '/Phrase.png')
    return [logo].map((image) => {
      const data = image.resize({ width: 64, height: 64 }).toBitmap()
      let coral = 0
      for (let i = 0; i < data.length; i += 4)
        if (
          data[i + 2] > 215 &&
          data[i + 1] > 70 &&
          data[i + 1] < 175 &&
          data[i] < 145
        )
          coral++
      return coral
    })
  })
  console.log('Phrase Dock artwork pixels', icon)
  assert.ok(icon.every((n) => n > 70))
  p.on('pageerror', (e) => {
    pageErrors.push(e)
    console.error(e)
  })
  p.setDefaultTimeout(3500)
  await p.locator('.jam-page').waitFor()
  await navigate(p, 'Rig')
  await p
    .locator('#rig')
    .waitFor()
    .catch(async (e) => {
      console.log(await p.locator('body').innerText())
      throw e
    })
  await checkInput(p)
  return p
}
try {
  // Keep design fixtures out of the shipped rig library.
  const { register, parallel, rig } = await import('./graph.ts')
  const { startEngine } = await import('../bridge/host.mjs')
  const engine = startEngine(
    dev
      ? resolve('../build/phrase_live')
      : resolve('release/Phrase.app/Contents/Resources/phrase_live'),
  )
  try {
    register(await engine.catalog())
  } finally {
    await engine.close()
  }
  const fixture = parallel(true)
  await mkdir(folder + '/Rigs', { recursive: true })
  await writeFile(
    folder + '/Rigs/parallel-bloom.json',
    JSON.stringify(parallel()),
  )
  await writeFile(
    folder + '/Rigs/' + fixture.id + '.json',
    JSON.stringify(fixture),
  )
  const series = rig('Signal test', {
    version: 1,
    output: 'delay',
    nodes: [
      { id: 'eq', model: 'three-band-eq', a: 'input' },
      { id: 'chorus', model: 'chorus', a: 'eq' },
      { id: 'delay', model: 'digital-delay', a: 'chorus' },
    ],
  })
  await writeFile(
    folder + '/Rigs/' + series.id + '.json',
    JSON.stringify(series),
  )
  const multi = structuredClone(series)
  multi.name = 'Three snapshots'
  multi.id = 'three-snapshots'
  multi.scenes = ['First', 'Second', 'Third'].map((name) => ({
    name,
    tone: structuredClone(series.scenes[0].tone),
  }))
  await writeFile(folder + '/Rigs/' + multi.id + '.json', JSON.stringify(multi))
  const modelTest = rig('Model test', {
    version: 1,
    output: 'mod',
    nodes: [
      { id: 'amp', model: 'nam-a2', a: 'input', params: { gain: -12 } },
      { id: 'cab', model: 'cab-ir', a: 'amp' },
      { id: 'mod', model: 'chorus', a: 'cab' },
    ],
  })
  modelTest.scenes[0].name = 'Glass'
  const tone = structuredClone(modelTest.scenes[0].tone)
  tone[0].params.gain = -6
  tone[0].bypass = true
  tone[1].mute = true
  modelTest.scenes.push({ name: 'Heat', tone })
  const modelFile = folder + '/Rigs/' + modelTest.id + '.json'
  await writeFile(modelFile, JSON.stringify(modelTest))
  const pairedRig = rig('Paired snapshots')
  pairedRig.scenes[0].name = 'First scene'
  pairedRig.scenes.push({ name: 'Last scene', tone: [] })
  await writeFile(
    folder + '/Rigs/' + pairedRig.id + '.json',
    JSON.stringify(pairedRig),
  )
  async function settled(p, live) {
    await p
      .locator(live ? 'main.performing #board' : 'main:not(.performing) #board')
      .waitFor()
    // ResizeObserver updates the board transform after Edit/Live changes the viewport.
    await p.evaluate(async () => {
      const board = document.querySelector('#board')
      let stable = 0,
        last = ''
      while (stable < 3) {
        await new Promise(requestAnimationFrame)
        const rect = board.getBoundingClientRect()
        const next = [rect.x, rect.y, rect.width, rect.height].join()
        stable = next === last ? stable + 1 : 0
        last = next
      }
    })
  }
  async function checkHeader(p, live) {
    await settled(p, live)
    const states = await p.evaluate(() => {
      const note = document.querySelector('#note'),
        cents = document.querySelector('#cents')
      const test = [
        ['', ''],
        ['E2', '−50 ct'],
        ['F♯4', '+49 ct'],
        ['E2', 'In tune'],
        ['', ''],
      ]
      return test.map(([n, c]) => {
        note.textContent = n
        cents.textContent = c
        const boxes = [
          ...document.querySelectorAll(
            'header .brand,header nav,header nav>*,#live,#theme,#pitch,#pitch svg,#note,#cents',
          ),
        ].map((el) => {
          const { x, y, width, height } = el.getBoundingClientRect()
          return [x, y, width, height]
        })
        return {
          boxes,
          fits:
            note.scrollWidth <= note.clientWidth &&
            cents.scrollWidth <= cents.clientWidth &&
            document.querySelector('nav').getBoundingClientRect().right <
              document.querySelector('#live').getBoundingClientRect().left,
        }
      })
    })
    for (const state of states) {
      assert.ok(state.fits)
      assert.deepEqual(state.boxes, states[0].boxes)
    }
    console.log('Stable tuner', live ? 'Live' : 'Edit', p.viewportSize().width)
    return states[0].boxes
  }
  async function checkConductors(p, live, scale) {
    await settled(p, live)
    const node = p.locator('[data-id="chorus"]')
    if (scale) {
      const current = await p
        .locator('#board')
        .evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a)
      await p
        .locator('#view')
        .evaluate(
          (el, deltaY) =>
            el.dispatchEvent(
              new WheelEvent('wheel', { bubbles: true, deltaY }),
            ),
          Math.log(current / scale) / 0.002,
        )
      await settled(p, live)
    }
    const samples = Array.from(
      { length: 128 },
      (_, i) => Math.sin(i * 0.23) * 0.45,
    )
    const button = node.locator(live ? '.liveSwitch' : '.power')
    for (const state of ['silent', 'playing', 'bypass', 'resumed']) {
      if (['bypass', 'resumed'].includes(state)) await button.click()
      await node.evaluate(
        drawSignal,
        state === 'silent' ? samples.map(() => 0) : samples,
      )
      const info = await p.evaluate(() => {
        const core = document.querySelector('[data-id="chorus"]')
        const surface = core.querySelector('canvas')
        const paths = [
          ...document.querySelectorAll(
            '#wires>g:not(.conductor)>path:first-child',
          ),
        ]
        const conductors = ['eq', 'chorus', 'delay'].map((id) =>
          document.querySelector('[data-for="' + id + '"] path'),
        )
        const segments = [
          paths[0],
          conductors[0],
          paths[1],
          conductors[1],
          paths[2],
          conductors[2],
          paths[3],
        ]
        const ends = segments.map((el) => {
          const matrix = el.getScreenCTM()
          const point = (t) => el.getPointAtLength(t).matrixTransform(matrix)
          return [
            point(0).y,
            point(el.getTotalLength()).y,
            parseFloat(getComputedStyle(el).strokeWidth) * matrix.a,
          ]
        })
        return {
          ends,
          scale: segments[0].getScreenCTM().a,
          off: core.classList.contains('off'),
          dashed: getComputedStyle(core, '::before').content,
          canvas: !!surface,
          painted: !!surface
            ?.getContext('2d')
            .getImageData(0, 0, 320, 160)
            .data.some((v) => v),
        }
      })
      if (scale)
        assert.ok(Math.abs(info.scale - scale) < 0.001, JSON.stringify(info))
      for (const [a, b, width] of info.ends) {
        assert.ok(
          Math.abs(a - info.ends[0][0]) < 0.01 && Math.abs(b - a) < 0.01,
        )
        assert.ok(Math.abs(width - 2.2 * info.scale) < 0.001)
      }
      assert.equal(info.dashed, 'none')
      assert.equal(info.off, state === 'bypass')
      assert.equal(info.canvas, !info.off)
      assert.equal(info.painted, state === 'playing' || state === 'resumed')
      if (state === 'resumed')
        console.log(
          live ? 'Live' : 'Edit',
          Math.round(info.scale * 100) + '%',
          'aligned, bypass and resume OK',
        )
    }
  }
  async function checkEquipment(p, live = false) {
    await settled(p, live)
    for (const selector of ['.amp-wave', '.cab-rings']) {
      const inside = p.locator(selector).first()
      const art = inside.locator('..')
      const frame = art.locator('rect').first()
      const before = await frame.boundingBox()
      const height = (await inside.boundingBox()).height
      await art.evaluate((el) =>
        el.closest('.node').style.setProperty('--signal', '1'),
      )
      await p.waitForFunction(
        ([s, h]) =>
          Math.abs(
            document.querySelector(s).getBoundingClientRect().height - h,
          ) > 0.3,
        [selector, height],
      )
      assert.deepEqual(await frame.boundingBox(), before)
      await art.evaluate((el) =>
        el.closest('.node').style.removeProperty('--signal'),
      )
    }
  }
  async function checkBypass(button) {
    const node = button.locator('..')
    await node.evaluate((el) => {
      el.style.setProperty('--signal', '1')
      el.querySelector('.art').appendChild(document.createElement('canvas'))
    })
    await button.click()
    await node.locator('.art canvas').waitFor({ state: 'detached' })
    const state = await node.evaluate((el) => {
      const style = getComputedStyle(el)
      return [style.color, style.getPropertyValue('--signal').trim()]
    })
    assert.match(state[0], /^rgb\((\d+), \1, \1\)$/)
    assert.equal(state[1], '0')
  }
  const starterIds = (page) =>
    page.evaluate(async () => {
      const items = await window.phrase.library({ action: 'list' })
      return items
        .filter((item) => item.kind === 'exercise')
        .map((item) => item.id)
    })
  const p = await launch()
  const starters = await starterIds(p)
  assert.ok(starters.length > 0, 'Expected the initial exercise library')
  assert.equal(new Set(starters).size, starters.length)
  const ids = await seedAudio(p, series.id)
  await checkSources(p, ids)
  await checkJam(p)
  await chooseRig(p, 'Clean')
  async function openSnapshots(page) {
    await chooseRig(page, 'Three snapshots')
    await page.locator('.node[data-id="eq"]').click()
    return page.locator('.params input').first()
  }
  const bass = await openSnapshots(p)
  const dots = p.locator('.snapshotDot')
  const values = []
  for (let i = 1; i <= 3; i++) {
    await p.keyboard.press(String(i))
    for (let j = 0; j < i; j++) await bass.press('ArrowRight')
    values.push(await bass.inputValue())
    await bass.evaluate((el) => el.blur())
    assert.equal(await dots.count(), i)
  }
  assert.equal(new Set(values).size, 3)
  await p.keyboard.press('1')
  assert.equal(await bass.inputValue(), values[0])
  const aligned = await dots.evaluateAll((items) =>
    items.every((dot) => {
      const a = dot.getBoundingClientRect(),
        b = dot.parentElement.getBoundingClientRect(),
        c = dot.previousElementSibling.getBoundingClientRect()
      return (
        Math.abs(a.top + a.bottom - b.top - b.bottom) < 1 &&
        b.right - a.right >= 14 &&
        Math.abs(a.left - c.right - 7) < 1
      )
    }),
  )
  assert.ok(aligned)
  await p.getByText('Second', { exact: true }).click({ button: 'right' })
  await p.getByText('Reset snapshot', { exact: true }).click()
  assert.equal(await dots.count(), 2)
  assert.equal(await bass.inputValue(), values[0])
  await p.keyboard.press('Meta+z')
  assert.equal(await dots.count(), 3)
  await p.keyboard.press('Meta+s')
  await p.getByText('Saved', { exact: true }).waitFor()
  assert.equal(await dots.count(), 0)
  await bass.press('ArrowRight')
  await bass.evaluate((el) => el.blur())
  await p.getByText('First', { exact: true }).click({ button: 'right' })
  await p.getByText('Reset snapshot', { exact: true }).click()
  assert.equal(await bass.inputValue(), values[0])
  assert.equal(await dots.count(), 0)
  console.log('Three independent snapshot edits, dots, reset and Save OK')
  await chooseRig(p, 'Mono')
  await p.locator('.node[data-id="amp"]').waitFor()
  for (const name of ['Edge', 'Sustain', 'Touch'])
    await p.getByText(name, { exact: true }).click()
  assert.equal(await p.locator('.node').count(), 4)
  await p.locator('.node[data-id="amp"]').click()
  await p.locator('#desk').getByText('NAM A2', { exact: true }).waitFor()
  await p.locator('.node[data-id="cab"]').click()
  await p.locator('#desk').getByText('Cab IR', { exact: true }).waitFor()
  const cab = p.locator('.node[data-id="cab"]')
  for (const [width, height] of [
    [900, 700],
    [1440, 900],
  ]) {
    await p.setViewportSize({ width, height })
    await settled(p, false)
    const actionRow = await p.locator('#desk .actions').evaluate((row) => {
      const bounds = row.getBoundingClientRect()
      const buttons = [...row.querySelectorAll('button')].map((b) =>
        b.getBoundingClientRect(),
      )
      return (
        buttons.length === 4 &&
        buttons.every(
          (b) =>
            Math.abs(b.y - buttons[0].y) < 1 && b.right <= bounds.right + 1,
        )
      )
    })
    assert.ok(actionRow, 'Module actions overflow at ' + width)
    const picker = p.locator('#moduleModel')
    await picker.press('ArrowDown')
    await p
      .locator('#desk [role=menuitemradio][aria-checked=true]:focus')
      .waitFor()
    await p.keyboard.press('Escape')
    await p.locator('#moduleModel[aria-expanded=false]:focus').waitFor()
    assert.equal(await picker.innerText(), 'Cab IR')
    await cab.hover()
    await cab.locator('.quick').waitFor()
    const popover = await cab.locator('.quick').boundingBox()
    const area = await p.locator('#view').boundingBox()
    assert.ok(
      popover.x >= area.x &&
        popover.y >= area.y &&
        popover.x + popover.width <= area.x + area.width &&
        popover.y + popover.height <= area.y + area.height,
    )
    await cab.locator('.quick button').last().hover()
  }
  async function checkModels(page, reopened) {
    await chooseRig(page, modelTest.name)
    const desk = page.locator('#desk')
    const model = desk.locator('h2 #moduleModel')
    const reset = desk.getByRole('button', { name: 'Reset', exact: true })
    const slider = desk.locator('.params input').first()
    const node = (id) => page.locator('.node[data-id="' + id + '"]').click()
    const scene = async (name) => {
      const button = page.locator('#memories .recall').filter({ hasText: name })
      await button.click()
      await button.and(page.locator('[aria-pressed=true]')).waitFor()
    }
    const pick = async (name) => {
      await model.click()
      await desk.getByRole('menuitemradio', { name, exact: true }).click()
      assert.equal(await model.innerText(), name)
    }
    const adjust = async () => {
      await slider.press('ArrowRight')
      await slider.evaluate((el) => el.blur())
      return slider.inputValue()
    }
    const undo = () => page.getByTitle('Undo', { exact: true }).click()
    if (!reopened) {
      for (const [family, initial] of [
        ['Amp', 'Clean Amp'],
        ['Cabinet', 'Open 1x12'],
      ]) {
        await page.locator('#addModule').click()
        await page
          .locator('#lib')
          .getByRole('button', { name: family, exact: true })
          .press('Enter')
        await model.getByText(initial, { exact: true }).waitFor()
        assert.equal(
          await page.locator('.node').count(),
          modelTest.nodes.length + 1,
        )
        await undo()
        assert.equal(
          await page.locator('.node').count(),
          modelTest.nodes.length,
        )
      }
    }
    await node('amp')
    if (!reopened) {
      assert.equal(await model.innerText(), 'NAM A2')
      await pick('Crunch Amp')
      assert.equal(await slider.inputValue(), '18')
      await undo()
      assert.equal(await model.innerText(), 'NAM A2')
      assert.equal(await slider.inputValue(), '-12')
      await scene('Heat')
      assert.equal(await slider.inputValue(), '-6')
      await scene('Glass')
      await pick('Crunch Amp')
      assert.ok(await reset.isDisabled())
      assert.equal(await adjust(), '18.1')
      await scene('Heat')
      assert.equal(await slider.inputValue(), '18')
      await adjust()
      await reset.click()
      assert.equal(await slider.inputValue(), '18')
      await node('cab')
      await pick('Closed 4x12')
      assert.equal(await slider.inputValue(), '65')
      await adjust()
      await reset.click()
      assert.equal(await slider.inputValue(), '65')
      await node('mod')
      assert.equal(await desk.locator('#preset,#moduleModel').count(), 0)
      const old = await slider.inputValue()
      assert.notEqual(await adjust(), old)
      await reset.click()
      assert.equal(await slider.inputValue(), old)
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await page.getByText('Saved', { exact: true }).waitFor()
      const stored = JSON.parse(await readFile(modelFile, 'utf8'))
      assert.deepEqual(stored.edges, modelTest.edges)
      for (const { tone } of stored.scenes)
        assert.deepEqual(
          tone.map((n) => n.model),
          ['crunch-amp', 'closed-4x12', 'chorus'],
        )
    }
    await scene('Glass')
    await node('amp')
    assert.equal(await model.innerText(), 'Crunch Amp')
    assert.equal(await slider.inputValue(), '18.1')
    await node('cab')
    assert.equal(await model.innerText(), 'Closed 4x12')
    await scene('Heat')
    await desk.getByRole('button', { name: 'Unmute', exact: true }).waitFor()
    await node('amp')
    assert.equal(await model.innerText(), 'Crunch Amp')
    assert.equal(await slider.inputValue(), '18')
    await desk.getByRole('button', { name: 'Enable', exact: true }).waitFor()
    assert.equal(await desk.locator('#preset').count(), 0)
    console.log('Shared models, per-scene parameters, routing and reset OK', {
      reopened,
    })
  }
  await checkModels(p, false)
  await chooseRig(p, 'Clean')
  await checkInput(p)
  await checkTools(p)
  await checkStudio(p, ids)
  await checkPractice(p)
  await navigate(p, 'Rig')
  await p.locator('#rig').click()
  const newRig = p
    .getByRole('dialog')
    .getByRole('button', { name: '+ New rig', exact: true })
  await newRig.press('Enter')
  await p.fill('#titleInput', 'Fresh rig')
  await p.keyboard.press('Enter')
  await p.getByText('Fresh rig', { exact: true }).waitFor()
  await checkInput(p)
  assert.equal(await p.locator('.node').count(), 2)
  assert.equal(await p.locator('.hit').count(), 1)
  await p.getByText('Save', { exact: true }).click()
  await p.locator('.lib-path').getByText('Rigs').waitFor()
  await p.getByRole('button', { name: 'Choose folder' }).click()
  await p.getByText('Saved', { exact: true }).waitFor()
  await p.locator('#rig').dblclick()
  const title = p.getByLabel('Rig name', { exact: true })
  await title.fill('Paired snapshots')
  await title.press('Enter')
  assert.equal(
    await title.evaluate((el) => el.validationMessage),
    'Name already in use',
  )
  await title.press('Escape')
  await p.getByRole('button', { name: 'Rename rig', exact: true }).click()
  await title.fill('Renamed rig')
  await title.press('Enter')
  await p.keyboard.press('Meta+z')
  await p.getByText('Fresh rig', { exact: true }).waitFor()
  await p.keyboard.press('Meta+Shift+z')
  await p.getByText('Renamed rig', { exact: true }).waitFor()
  await p.keyboard.press('Meta+s')
  await p.getByText('Saved', { exact: true }).waitFor()
  await chooseRig(p, 'Paired snapshots')
  assert.equal(await p.locator('.snapshot svg,.pencil').count(), 0)
  for (const name of ['Last scene', 'First scene']) {
    const item = p.getByRole('button', { name, exact: true })
    const before = await item.boundingBox()
    await item.hover()
    await item.focus()
    assert.deepEqual(await item.boundingBox(), before)
    await item.click()
    await p.getByRole('button', { name, pressed: true }).waitFor()
    assert.deepEqual(await item.boundingBox(), before)
    const centered = await item.evaluate((el) => {
      const a = el.getBoundingClientRect(),
        b = el.querySelector('span').getBoundingClientRect()
      return (
        Math.abs(a.left + a.right - b.left - b.right) < 0.1 &&
        Math.abs(a.top + a.bottom - b.top - b.bottom) < 0.1
      )
    })
    assert.ok(centered)
  }
  const final = p.getByRole('button', { name: 'Last scene' })
  await final.dblclick()
  await p.locator('.snapshot input').fill('Second Solo')
  await p.keyboard.press('Enter')
  await p.getByRole('button', { name: 'First scene', pressed: true }).waitFor()
  await p.getByText('Second Solo').click({ button: 'right' })
  assert.deepEqual(await p.locator('.snapshotMenu button').allTextContents(), [
    'Rename',
    'Reset snapshot',
    'Delete',
  ])
  await p.getByText('Rename', { exact: true }).click()
  await p.locator('.snapshot input').fill('Last scene')
  await p.keyboard.press('Enter')
  await final.click({ button: 'right' })
  await p.getByText('Delete', { exact: true }).click()
  assert.equal(await p.locator('.snapshot').count(), 1)
  await p.keyboard.press('Meta+z')
  await p.getByText('Saved', { exact: true }).waitFor()
  await p.keyboard.press('l')
  await p.locator('.performing #memories .recall').first().dblclick()
  await p.keyboard.press('F2')
  await p
    .locator('.performing #memories .recall')
    .first()
    .click({ button: 'right' })
  assert.equal(await p.locator('.snapshot input,.snapshotMenu').count(), 0)
  await p.keyboard.press('Escape')
  await chooseRig(p, 'Signal test')
  await checkInput(p)
  await p.setViewportSize({ width: 1440, height: 900 })
  assert.equal(await p.locator('#banks,#overwrite').count(), 0)
  await p.click('#compare')
  await p.getByText('Copy A to B').click()
  await p.click('#compare')
  await p.locator('#banks').waitFor({ state: 'detached' })
  const layoutCheck = async (page) => {
    await settled(page, false)
    const centered = await page.evaluate(() => {
      const center = (el) => {
        const { x, y, width, height } = el.getBoundingClientRect()
        return [x + width / 2, y + height / 2]
      }
      const axis = center(document.querySelector('#viewTools'))[1]
      const controls = [
        ...document.querySelectorAll('#viewTools > *, #cpu'),
      ].filter((el) => el.offsetHeight)
      const sameRow = controls.every(
        (el) => Math.abs(center(el)[1] - axis) < 0.01,
      )
      const icons = ['#minus', '#plus'].every((id) => {
        const button = document.querySelector(id)
        const mark = center(button.querySelector('path'))
        return center(button).every((v, i) => Math.abs(v - mark[i]) < 0.01)
      })
      return { sameRow, icons }
    })
    assert.deepEqual(centered, { sameRow: true, icons: true })
    const coords = await page.evaluate(() => {
      const rect = (s) => document.querySelector(s).getBoundingClientRect()
      return [
        rect('#ports').right,
        rect('#minus').left,
        rect('#viewTools small').left,
        rect('#plus').left,
        rect('#fit').left,
        rect('#fit').right,
        rect('#viewTools button:last-child').left,
        rect('#viewTools').right,
        innerWidth,
      ]
    })
    const [ports, minus, percent, plus, fit, fitRight, arrange, right, width] =
      coords
    assert.ok(
      ports < width * 0.33 &&
        minus > width * 0.59 &&
        minus < percent &&
        percent < plus &&
        plus < fit &&
        fitRight <= arrange &&
        right > width * 0.94 &&
        right <= width,
    )
    const fitButton = page.getByRole('button', { name: 'Fit', exact: true })
    await fitButton.waitFor()
    assert.equal(await fitButton.locator('span').isVisible(), width > 1100)
    console.log('Canvas controls', width, Math.round(percent))
  }
  await layoutCheck(p)
  const eqNode = p.locator('.node[data-id="eq"]')
  await eqNode.hover()
  const quick = eqNode.locator('.quick')
  assert.equal(await quick.locator('button').count(), 3)
  const label = await eqNode.locator('.name').boundingBox()
  const box = await quick.boundingBox()
  assert.ok(Math.abs(box.y - label.y - label.height - 12) < 1)
  const second = quick.locator('button').nth(1)
  await second.hover()
  const initial = await second.innerText()
  await p.mouse.down()
  await p.mouse.move(box.x + box.width / 2, box.y + 7)
  await p.mouse.up()
  assert.notEqual(await second.innerText(), initial)
  await p.keyboard.press('Meta+z')
  assert.equal(await second.innerText(), initial)
  await p.mouse.move(1, 1)
  const original = await p.locator('#viewTools small').innerText()
  // Fit must retain manual placement. Auto Layout should restore the grid.
  const positions = () =>
    p
      .locator('#board .node')
      .evaluateAll((nodes) =>
        nodes.map((n) => [n.dataset.id, n.style.left, n.style.top]),
      )
  const grid = await positions()
  const labelBox = await eqNode.locator('.name').boundingBox()
  await p.mouse.move(
    labelBox.x + labelBox.width / 2,
    labelBox.y + labelBox.height / 2,
  )
  await p.mouse.down()
  await p.mouse.move(
    labelBox.x + labelBox.width / 2,
    labelBox.y + labelBox.height / 2 - 55,
    { steps: 8 },
  )
  await p.mouse.up()
  const manual = await positions()
  assert.notDeepEqual(manual, grid)
  await p.click('#fit')
  const fitted = await p.locator('#viewTools small').innerText()
  await p.click('#plus')
  assert.notEqual(await p.locator('#viewTools small').innerText(), fitted)
  await p.getByRole('button', { name: 'Fit', exact: true }).click()
  await settled(p, false)
  assert.equal(await p.locator('#viewTools small').innerText(), fitted)
  assert.deepEqual(await positions(), manual)
  await p.click('#plus')
  await p.getByText('Auto Layout', { exact: true }).click()
  assert.equal(await p.locator('#viewTools small').innerText(), original)
  assert.deepEqual(await positions(), grid)
  const offlineWaves = async (page, enabled) => {
    assert.equal(
      await page.locator('#audioV').getAttribute('data-state'),
      'idle',
    )
    const button = page.getByRole('button', {
      name: enabled ? 'Waves on' : 'Waves off',
      exact: true,
    })
    await button.waitFor()
    assert.equal(await button.getAttribute('aria-pressed'), String(enabled))
  }
  await offlineWaves(p, true)
  await p.click('#waves')
  await offlineWaves(p, false)
  await p.keyboard.press('l')
  await settled(p, true)
  await offlineWaves(p, false)
  await p.click('#waves')
  await offlineWaves(p, true)
  await p.keyboard.press('Escape')
  await settled(p, false)
  await offlineWaves(p, true)
  console.log(
    'Fit preserves manual placement, Auto Layout and offline Waves OK',
  )
  const first = p.locator('.snapshot').first()
  await first.hover()
  await first.locator('.recall').press('F2')
  await first.locator('input').fill('Not committed')
  await p.keyboard.press('Escape')
  assert.equal(await first.locator('.recall').innerText(), 'Default')
  await first.locator('.recall').click({ button: 'right' })
  assert.ok(await p.getByText('Delete', { exact: true }).isDisabled())
  await p.keyboard.press('Escape')
  await p.mouse.move(1, 1)
  const wideHeader = await checkHeader(p, false)
  for (const zoom of [0.7, 1, 2.19]) await checkConductors(p, false, zoom)
  await p.keyboard.press('l')
  assert.deepEqual(await checkHeader(p, true), wideHeader)
  await p.locator('#rig').click()
  await p.getByRole('dialog', { name: 'Choose a rig' }).waitFor()
  await libraryItem(p.getByRole('dialog'), 'Clean').waitFor()
  if (await p.getByRole('button', { name: '+ New rig', exact: true }).count())
    pageErrors.push(new Error('Live mode must not expose New rig'))
  assert.equal(await p.locator('#renameRig').count(), 0)
  await p.keyboard.press('Escape')
  await checkConductors(p, true)
  await p.setViewportSize({ width: 900, height: 700 })
  const narrowHeader = await checkHeader(p, true)
  await checkConductors(p, true)
  await p.keyboard.press('Escape')
  assert.deepEqual(await checkHeader(p, false), narrowHeader)
  await chooseRig(p, 'Parallel Bloom')
  await p.setViewportSize({ width: 1440, height: 900 })
  await checkInput(p)
  await p.locator('.node[data-id="n0"]').click()
  await p.locator('#wet[d]').waitFor()
  await checkEquipment(p)
  if (process.env.PHRASE_SCREENSHOTS)
    await p.screenshot({
      path: (process.env.PHRASE_SCREENSHOT_DIR || 'dist') + '/edit.png',
    })
  const drag = async (source, target) => {
    const a = await source.boundingBox(),
      b = await target.boundingBox()
    await p.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
    await p.mouse.down()
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 })
    await p.mouse.up()
  }
  const node = (id) => p.locator('[data-id="' + id + '"]')
  const output = (id) => node(id).locator('[data-out=true]').first()
  const slider = await p.locator('.params input').first().boundingBox()
  const before = await p.locator('.params output').first().innerText()
  await p.mouse.move(slider.x + slider.width / 2, slider.y + slider.height / 2)
  await p.mouse.down()
  await p.mouse.move(
    slider.x + slider.width * 0.8,
    slider.y + slider.height / 2,
    { steps: 14 },
  )
  await p.mouse.up()
  assert.notEqual(await p.locator('.params output').first().innerText(), before)
  await p.keyboard.press('Meta+z')
  await p.getByText('Saved', { exact: true }).waitFor()
  await p.click('#ports')
  await drag(output('n2'), node('n0'))
  await p.getByText('Feedback loop blocked').waitFor()
  const cut = await p.locator('.hit').nth(4).boundingBox()
  await p.mouse.click(cut.x + cut.width / 2, cut.y + cut.height / 2)
  await p.getByText(/Incomplete path|Disconnected/).waitFor()
  const reset = rigReset(p)
  const cutCount = await p.locator('.hit').count()
  await reset.click()
  await p.getByText('Saved', { exact: true }).waitFor()
  assert.equal(await p.locator('.hit').count(), cutCount + 1)
  assert.ok(await reset.isDisabled())
  await p.keyboard.press('Meta+z')
  await p.getByText(/Incomplete path|Disconnected/).waitFor()
  assert.equal(await p.locator('.hit').count(), cutCount)
  await drag(output('n2'), node('n4'))
  await p.getByText('Saved', { exact: true }).waitFor()
  await p.keyboard.press('x')
  await checkBypass(p.locator('.selected .power'))
  assert.equal(await p.locator('#wave,#wet').count(), 0)
  await p.keyboard.press('x')
  assert.equal(await p.locator('.selected.off').count(), 0)
  await p.keyboard.press('Meta+z')
  await p.keyboard.press('Meta+z')
  await p.getByText('Saved', { exact: true }).waitFor()
  await chooseRig(p, 'Triple Current')
  await checkInput(p)
  await p.setViewportSize({ width: 900, height: 700 })
  assert.equal(await p.locator('.node').count(), 22)
  await p.keyboard.press('l')
  await checkEquipment(p, true)
  await checkBypass(p.locator('.liveSwitch').first())
  await p.keyboard.press('Backspace')
  await p.keyboard.press('ArrowRight')
  if (process.env.PHRASE_SCREENSHOTS)
    await p.screenshot({
      path: (process.env.PHRASE_SCREENSHOT_DIR || 'dist') + '/live.png',
    })
  assert.equal(await p.locator('.node').count(), 22)
  await p.keyboard.press('Escape')
  await p.click('#theme')
  if (process.env.PHRASE_SCREENSHOTS)
    await p.screenshot({
      path: (process.env.PHRASE_SCREENSHOT_DIR || 'dist') + '/small.png',
    })
  await p.click('#capture')
  await p.fill('#titleInput', 'Before rename')
  await p.keyboard.press('Enter')
  const last = p.locator('.snapshot').last()
  await last.hover()
  await last.locator('.recall').dblclick()
  await last.locator('input').fill('Reopened')
  await p.keyboard.press('Enter')
  await last.locator('.recall').click({ button: 'right' })
  assert.ok(await p.getByText('Reset snapshot', { exact: true }).isDisabled())
  await p.keyboard.press('Escape')
  await p.getByText('Save', { exact: true }).click()
  await p.getByText('Saved', { exact: true }).waitFor()
  await p.click('#waves')
  await offlineWaves(p, false)
  await app.close()
  const q = await launch()
  const restoredIds = await starterIds(q)
  for (const id of starters)
    assert.equal(restoredIds.filter((item) => item === id).length, 1)
  await offlineWaves(q, false)
  await q.click('#waves')
  await offlineWaves(q, true)
  await checkSources(q, ids)
  await checkLibrary(q, ids)
  await checkMix(q, ids)
  await reopenLibrary(q, ids)
  await q.getByText('Reopened').waitFor()
  await checkModels(q, true)
  const reopened = await openSnapshots(q)
  for (let i = 1; i <= 3; i++) {
    await q.keyboard.press(String(i))
    assert.equal(await reopened.inputValue(), values[i - 1])
    assert.equal(await q.locator('.snapshotDot').count(), 0)
  }
  await chooseRig(q, 'Triple Current')
  await q.getByText('Reopened').waitFor()
  console.log('All three tones persisted after restart')
  await q.locator('#rig').click()
  await libraryItem(q.getByRole('dialog'), 'Renamed rig').waitFor()
  assert.equal(await libraryItem(q.getByRole('dialog'), 'Fresh rig').count(), 0)
  await q.keyboard.press('Escape')
  assert.equal(await q.locator('.node').count(), 22)
  await q.keyboard.press('/')
  const modules = q.locator('#lib')
  await modules.locator('.item').first().waitFor()
  const moduleNames = await modules.locator('.item').allTextContents()
  assert.deepEqual(
    moduleNames
      .filter((name) =>
        [
          'Amp',
          'Cabinet',
          'Clean Amp',
          'Crunch Amp',
          'Open 1x12',
          'Closed 4x12',
          'NAM A2',
          'Cab IR',
        ].includes(name),
      )
      .sort(),
    ['Amp', 'Cabinet'],
  )
  const category = modules.locator('.category').first()
  await category.click()
  assert.equal(await category.getAttribute('aria-expanded'), 'false')
  await category.click()
  assert.equal(await category.getAttribute('aria-expanded'), 'true')
  await modules.getByRole('button', { name: 'Manage models' }).click()
  await modules.getByRole('button', { name: 'Open models folder' }).waitFor()
  await modules.getByRole('button', { name: 'Close modules' }).click()
  await modules.waitFor({ state: 'hidden' })
  await q.keyboard.press('/')
  await q.fill('#search', 'chorus')
  await q.keyboard.press('Enter')
  await q.getByText(/Unconnected modules ignored/).waitFor()
  const addedSlider = q.locator('.params input').first()
  const startingValue = await addedSlider.inputValue()
  await addedSlider.press('ArrowRight')
  await addedSlider.evaluate((el) => el.blur())
  assert.equal(await q.locator('.snapshotDot').count(), 1)
  await q
    .locator('.snapshot .recall[aria-pressed=true]')
    .click({ button: 'right' })
  await q.getByText('Reset snapshot', { exact: true }).click()
  assert.equal(await addedSlider.inputValue(), startingValue)
  assert.equal(await q.locator('.snapshotDot').count(), 0)
  await rigReset(q).click()
  await q.getByText('Saved', { exact: true }).waitFor()
  await q.setViewportSize({ width: 900, height: 700 })
  await layoutCheck(q)
  assert.equal(await q.locator('#banks').count(), 0)
  for (const id of ['input', 'output']) {
    await q.locator('[data-id="' + id + '"]').click()
    await q.locator('#desk').getByText('AUDIO · OFFLINE').waitFor()
    assert.equal(await q.locator('#desk select').count(), 0)
  }
  await q.click('#audioV')
  await closeAudio(q)
  // This process has its own temporary profile. Keep the engine offline
  // while testing the active controls, without opening an audio device.
  await app.evaluate(({ ipcMain }) => {
    for (const key of ['audio', 'monitor', 'meters', 'devices'])
      ipcMain.removeHandler(key)
    // The renderer needs a valid input format, even on a headless test host.
    ipcMain.handle('devices', () => [
      {
        name: 'Isolated meter input',
        inputs: 1,
        outputs: 1,
        rates: [48000],
        blocks: [64],
      },
      {
        name: 'Isolated headphones',
        inputs: 0,
        outputs: 2,
        rates: [48000],
        blocks: [64],
        outputRates: [44100],
        outputBlocks: [512],
      },
      {
        name: 'Isolated speakers',
        inputs: 0,
        outputs: 2,
        rates: [44100, 48000],
        blocks: [512],
      },
    ])
    ipcMain.handle('audio', (_event, options) => {
      globalThis.testAudio = !!options
      globalThis.testOptions = options
    })
    globalThis.monitorCount = 0
    ipcMain.handle('monitor', (_, options) => {
      globalThis.lastMonitor = options
      globalThis.monitorCount++
      return { ok: true }
    })
    ipcMain.handle('meters', () => {
      const signal = globalThis.pitchSignal
      const pitches = []
      if (signal) {
        const frame = (signal.frame = signal.practice
          ? signal.frame + 240
          : signal.startFrame +
            Math.round((performance.now() - signal.startTime) * 48))
        pitches.push({
          frame,
          hz: 440 * 2 ** ((signal.midi - 69) / 12),
          confidence: 1,
          level: 0.1,
          onset: signal.onset,
        })
        signal.onset = false
      }
      return {
        live: true,
        frames: signal?.frame ?? Math.floor(performance.now() * 48),
        transport: globalThis.jamTransport,
        outputRate: globalThis.testOptions?.outputRate,
        outputBlock:
          globalThis.testOptions?.output === 'Isolated headphones' ? 512 : 64,
        pitches,
        rate: 48000,
        block: 64,
        xruns: 0,
        input: signal ? 0.1 : 0,
        output: 0,
        hz: pitches[0]?.hz ?? null,
        dsp: 0,
        cpu: 0,
        appCPU: 0,
        nodes: [{ id: 'n2', peak: 0.05, dsp: 0, wave: [0, 0.05, 0, -0.05, 0] }],
      }
    })
  })
  const audioDialog = q.getByRole('dialog', { name: 'Audio', exact: true })
  for (const id of ['input', 'output']) {
    await q.click('#audioV')
    await audioDialog.getByRole('button', { name: 'Rescan' }).waitFor()
    const input = audioDialog.getByLabel('Input', { exact: true })
    await input.selectOption({ label: 'Isolated meter input' })
    if (id === 'output')
      await audioDialog
        .getByLabel('Output', { exact: true })
        .selectOption({ label: 'Isolated meter input' })
    await audioDialog
      .getByRole('button', {
        name: id === 'input' ? 'Start meters' : 'Start audio',
      })
      .click()
    await q.locator('#audioV[data-state=active]').waitFor()
    assert.equal(await app.evaluate(() => globalThis.testAudio), true)
    const waves = q.locator('#waves')
    if (id === 'input') {
      await checkLivePitch(app, q)
      await checkPracticeFinish(app, q)
      const effect = q.locator('.node[data-id="n2"]')
      await effect.click()
      await q.locator('#wave[d]').waitFor()
      const peak = await q.locator('#level').innerText()
      const amplitude = () =>
        q.locator('#wave').evaluate((el) => el.getBBox().height)
      const canvasHeight = () =>
        effect.locator('canvas').evaluate((el) => {
          const pixels = el.getContext('2d').getImageData(0, 0, 320, 160).data
          let rows = 0
          for (let row = 0; row < 160; row++)
            if (pixels.subarray(row * 1280, (row + 1) * 1280).some((x) => x))
              rows++
          return rows
        })
      const large = await amplitude(),
        largeCanvas = await canvasHeight()
      assert.equal(large, 48)
      await waves.click({ button: 'right' })
      await q
        .locator('#waveRange [aria-checked=true]')
        .getByText('10×', { exact: true })
        .waitFor()
      await q.locator('#waveRange').getByText('1×', { exact: true }).click()
      assert.ok(Math.abs(large / (await amplitude()) - 10) < 0.01)
      assert.ok(largeCanvas > 6 * (await canvasHeight()))
      await effect.click({ button: 'right' })
      await q.locator('#waveRange').getByText('100×', { exact: true }).click()
      await q.getByText('Outside display range').waitFor()
      assert.equal(await amplitude(), 96)
      await q.locator('#trace').click({ button: 'right' })
      await q.locator('#waveRange').getByText('10×', { exact: true }).click()
      assert.equal(await amplitude(), large)
      assert.equal(await q.locator('#level').innerText(), peak)
      assert.equal(await app.evaluate(() => globalThis.monitorCount), 0)
      assert.equal(await q.evaluate(() => localStorage.waveRange), '0.1')
      await q.keyboard.press('l')
      await settled(q, true)
      await waves.press('ArrowDown')
      await q.locator('#waveRange').getByText('2×', { exact: true }).click()
      await waves.click({ button: 'right' })
      await q.locator('#waveRange').getByText('10×', { exact: true }).click()
      await q.keyboard.press('Escape')
      await settled(q, false)
      console.log(
        'Wave ranges: Edit and Live, 10x, limits, unchanged gain and peak OK',
      )
    }
    if (id === 'output') await checkJamRecording(app, q, ids)
    for (const width of [900, 1440]) {
      await q.setViewportSize({ width, height: width === 900 ? 700 : 900 })
      await settled(q, false)
      const positions = () =>
        q
          .locator(
            '.title #rig, #status, .modeButtons > button, .title .ops > button, #tonebar, #capture, #stage, #desk',
          )
          .evaluateAll((items) =>
            items.map((el) => {
              const { x, y, width, height } = el.getBoundingClientRect()
              return [x, y, width, height]
            }),
          )
      const original = await positions()
      const pencil = q.locator('#renameRig')
      const icon = await pencil.boundingBox()
      const [left, top, , height] = original[0]
      assert.ok(icon.x >= 0 && icon.x + icon.width <= left + 0.1)
      assert.ok(Math.abs(icon.y + icon.height / 2 - top - height / 2) < 1)
      await pencil.hover()
      assert.deepEqual(await positions(), original)
      await q.click('#compare')
      await q.locator('#banks').waitFor()
      assert.deepEqual(await positions(), original)
      const anchor = await q.locator('#compare').boundingBox(),
        popup = await q.locator('#banks').boundingBox()
      assert.equal(popup.x, anchor.x)
      assert.equal(popup.y, anchor.y + anchor.height + 8)
      const toggleWaves = async () => {
        const previous = await waves.innerText()
        await waves.click()
        await q
          .getByText(previous === 'Waves on' ? 'Waves off' : 'Waves on', {
            exact: true,
          })
          .waitFor()
        assert.deepEqual(await positions(), original)
      }
      await toggleWaves()
      await toggleWaves()
      const boxes = await q
        .locator('.modeButtons > button, .title .ops > button')
        .evaluateAll((items) =>
          items.map((el) => {
            const box = el.getBoundingClientRect()
            return [
              box.y + box.height / 2,
              box.right,
              getComputedStyle(el).borderTopWidth,
            ]
          }),
        )
      assert.equal(boxes.length, 7)
      assert.ok(
        boxes.every(
          ([y, right, border]) =>
            Math.abs(y - boxes[0][0]) < 1 && right < width && border !== '0px',
        ),
      )
      await layoutCheck(q)
      if (process.env.PHRASE_TOOLBAR_CHECK && id === 'input')
        await q.screenshot({
          path:
            (process.env.PHRASE_SCREENSHOT_DIR || 'dist') +
            '/toolbar-' +
            width +
            '.png',
        })
      await q.click('#compare')
      await q.locator('#banks').waitFor({ state: 'detached' })
      assert.deepEqual(await positions(), original)
      console.log('Stable Compare and Waves', width)
    }
    await q.setViewportSize({ width: 900, height: 700 })
    const previous = await waves.innerText()
    await waves.click()
    await q
      .getByText(previous === 'Waves on' ? 'Waves off' : 'Waves on', {
        exact: true,
      })
      .waitFor()
    await q.locator('[data-id="' + id + '"]').click()
    await q.click('#audioV')
    if (id === 'output') {
      const output = audioDialog.getByLabel('Output', { exact: true })
      const apply = audioDialog.getByRole('button', { name: 'Apply devices' })
      await output.selectOption('Isolated headphones')
      const badge = audioDialog.locator('.audioConversion')
      assert.match(await badge.innerText(), /Resampling · 48 → 44.1 kHz/)
      assert.equal(
        await audioDialog.getByLabel('Input rate (Hz)').inputValue(),
        '48000',
      )
      await apply.click()
      await audioDialog.waitFor({ state: 'hidden' })
      assert.equal(
        await app.evaluate(() => globalThis.testOptions.outputRate),
        44100,
      )
      await q.click('#audioV')
      await badge.waitFor()
      assert.equal(await apply.isDisabled(), true)
      await output.selectOption('Isolated speakers')
      assert.equal(await badge.count(), 0)
      await apply.click()
      await audioDialog.waitFor({ state: 'hidden' })
      assert.equal(
        await app.evaluate(() => globalThis.testOptions.outputRate),
        48000,
      )
      console.log(
        'Independent input and output rates, auto-resampling and Apply OK',
      )
      // Isolate device settings but render the actual patches sent by the UI
      // through native offline DSP. A silent master would also mute backing audio.
      await app.evaluate(({ ipcMain }) => {
        globalThis.outputPatches = []
        ipcMain.removeHandler('apply')
        ipcMain.handle('apply', (_, patch) => {
          globalThis.outputPatches.push(patch)
        })
      })
      await chooseRig(q, 'Signal test')
      await settled(q, false)
      const ports = q.locator('#ports')
      if ((await ports.getAttribute('aria-pressed')) === 'false')
        await ports.click()
      const destination = q.locator('.node[data-id="output"]')
      await destination.click()
      const gain = q.locator('#desk .ioMeter input')
      const startGain = Number(await gain.inputValue())
      const gainUpdates = await app.evaluate(() => globalThis.monitorCount)
      const wire = await q.locator('#wires .hit').last().boundingBox()
      await q.mouse.click(wire.x + wire.width / 2, wire.y + wire.height / 2)
      await q
        .locator('#hint.warn')
        .filter({ hasText: 'Guitar muted' })
        .waitFor()
      await settled(q, false)
      await gain.press('ArrowRight')
      assert.equal(Number(await gain.inputValue()), startGain + 1)
      assert.equal(
        await app.evaluate(() => globalThis.lastMonitor.outputGain),
        startGain + 1,
      )
      assert.equal(await app.evaluate(() => globalThis.testAudio), true)
      await q
        .locator('.node[data-id="delay"] [data-out=true]')
        .dragTo(destination)
      await q.locator('#hint.warn').waitFor({ state: 'detached' })
      await settled(q, false)
      await destination.click()
      assert.equal(Number(await gain.inputValue()), startGain + 1)
      assert.equal(
        await app.evaluate(() => globalThis.monitorCount),
        gainUpdates + 1,
      )
      const patches = await app.evaluate(() => globalThis.outputPatches)
      assert.equal(patches.length, 3)
      assert.deepEqual(patches[2], patches[0])
      const audible = await q.evaluate(async (patches) => {
        const samples = Float32Array.from(
          { length: 4096 },
          (_, i) => Math.sin(i / 31) / 4,
        )
        return Promise.all(
          patches.map(async (patch) => {
            const wet = await window.phrase.reamp({
              rate: 48000,
              samples,
              patch,
            })
            return wet.some((x) => x !== 0)
          }),
        )
      }, patches)
      assert.deepEqual(audible, [true, false, true])
      console.log(
        'Output cable cut silences the rig, gain survives reconnection OK',
      )
      await q.click('#audioV')
    }
    await audioDialog.getByRole('button', { name: 'Stop audio' }).click()
    await q.locator('#audioV[data-state=idle]').waitFor()
    await closeAudio(q)
    assert.equal(await app.evaluate(() => globalThis.testAudio), false)
    await offlineWaves(q, previous === 'Waves off')
    console.log('Offline meter display test passed:', id)
  }
  assert.deepEqual(pageErrors, [])
} finally {
  await app?.evaluate(({ app }) => app.exit()).catch(() => {})
  await rm(folder, { recursive: true, force: true })
}
