import assert from 'node:assert/strict'

export async function navigate(page, name) {
  const nav = page.getByRole('navigation', { name: 'Main' })
  if (
    !(await nav
      .getByText(name, { exact: true })
      .evaluate((el) => el.hasAttribute('aria-current')))
  )
    await nav.getByRole('button', { name, exact: true }).click()
  assert.equal(await nav.locator('[aria-current="page"]').innerText(), name)
}

// Use the production preload, IPC, WAV encoder and disk store. Nothing plays.
export async function seedAudio(page, rigId) {
  return page.evaluate(async (rigId) => {
    const rate = 24000
    const tone = (hz) => ({
      rate,
      channels: [
        Float32Array.from(
          { length: rate * 2 },
          (_, i) => 0.125 * Math.sin((2 * Math.PI * hz * i) / rate),
        ),
      ],
    })
    const backing = await window.phrase.saveAsset({
      asset: { kind: 'backing', name: 'Pulse test', bpm: 90 },
      audio: { original: tone(110) },
    })
    const take = await window.phrase.saveAsset({
      asset: {
        kind: 'recording',
        name: 'Alignment test',
        bpm: 90,
        data: { rigId, scene: 'Default', backingId: backing.id, start: 0 },
      },
      audio: { dry: tone(220), wet: tone(330) },
    })
    return { backing: backing.id, take: take.id }
  }, rigId)
}

export async function checkSources(page, ids) {
  const tracks = await page.evaluate(async ({ take, backing }) => {
    const results = []
    for (const [id, track, hz] of [
      [backing, 'original', 110],
      [take, 'dry', 220],
      [take, 'wet', 330],
    ]) {
      const { rate, channels } = await window.phrase.readAudio({ id, track })
      const intact = channels[0].every(
        (sample, i) =>
          Math.abs(sample - 0.125 * Math.sin((2 * Math.PI * hz * i) / rate)) <
          1e-6,
      )
      results.push([track, rate, channels.length, channels[0].length, intact])
    }
    return results
  }, ids)
  for (const [track, ...details] of tracks)
    assert.deepEqual(details, [24000, 1, 48000, true], track)
}

async function checkLayout(page, screen, anchor) {
  await anchor.waitFor()
  const original = page.viewportSize()
  const modal = (await page.locator('dialog[open]').count()) > 0
  for (const [width, height] of [
    [900, 700],
    [1440, 900],
  ]) {
    await page.setViewportSize({ width, height })
    for (let i = 0; i < 2; i++) {
      const result = await anchor.evaluate(async (el) => {
        await document.fonts.ready
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        )
        const root = document.documentElement
        const visible = (node) => {
          const rect = node.getBoundingClientRect()
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            rect.x >= -1 &&
            rect.y >= -1 &&
            rect.right <= innerWidth + 1 &&
            rect.bottom <= innerHeight + 1
          )
        }
        const controls = [
          el,
          ...document.querySelectorAll('header nav > *, #theme'),
        ]
        const misaligned = []
        function center(node, axis) {
          const box = node.getBoundingClientRect()
          return axis === 'x' ? box.x + box.width / 2 : box.y + box.height / 2
        }
        function compare(a, b, axis) {
          if (Math.abs(center(a, axis) - center(b, axis)) > 0.6)
            misaligned.push([axis, a.outerHTML.slice(0, 70)])
        }
        const gauge = document.querySelector('#pitch svg')
        for (const side of document.querySelectorAll('#note, #cents')) {
          compare(side, gauge, 'y')
          if (
            !side.textContent &&
            getComputedStyle(side, '::before').height !== '2px'
          )
            misaligned.push(['dash', side.id])
        }
        for (const icon of document.querySelectorAll(
          '.jam-disc > svg, .jam-icon > svg, .st-foot .st-dark > svg, .title .arrow > svg, #capture > svg, #plus > svg, #minus > svg, .scene button > svg',
        )) {
          compare(icon, icon.parentElement, 'x')
          compare(icon, icon.parentElement, 'y')
        }
        for (const text of document.querySelectorAll(
          '.jam-name span, button#rig span',
        )) {
          compare(text, text.nextElementSibling, 'y')
          if (text.closest('.jam-name'))
            compare(text, text.closest('.jam-hero'), 'x')
        }
        return {
          misaligned,
          dark: root.classList.contains('night'),
          overflow: Math.max(
            0,
            root.scrollWidth - innerWidth,
            root.scrollHeight - innerHeight,
          ),
          clipped: controls
            .filter((node) => !visible(node))
            .map((node) => node.outerHTML.slice(0, 120)),
        }
      })
      assert.equal(result.overflow, 0, screen + ' ' + width)
      assert.deepEqual(result.clipped, [], screen + ' ' + width)
      assert.deepEqual(result.misaligned, [], screen + ' ' + width)
      if (screen === 'studio') {
        const rows = await page
          .locator('.st-row[data-source]')
          .evaluateAll((items) =>
            items.map((row) => {
              const { top, bottom, height } = row.getBoundingClientRect()
              const fits = [
                ...row.querySelectorAll('button,input,.st-clip'),
              ].every((control) => {
                const rect = control.getBoundingClientRect()
                return rect.top >= top - 1 && rect.bottom <= bottom + 1
              })
              return { height, fits }
            }),
          )
        assert.equal(rows.length, 3)
        assert.ok(
          rows.every(
            (r) =>
              r.fits &&
              r.height === rows[0].height &&
              r.height >= 86 &&
              r.height <= 104,
          ),
          JSON.stringify(rows),
        )
        const aligned = await page
          .locator('.st-master input')
          .evaluate((master) => {
            const reference = master.getBoundingClientRect()
            return [...document.querySelectorAll('.st-right input')].every(
              (slider) => {
                const rect = slider.getBoundingClientRect()
                return (
                  Math.abs(rect.left - reference.left) < 1 &&
                  Math.abs(rect.right - reference.right) < 1 &&
                  rect.width >= 75
                )
              },
            )
          })
        assert.ok(aligned, 'Studio channel and master controls at ' + width)
        if (!i)
          console.log(
            'Studio track heights',
            width,
            rows.map((r) => r.height),
          )
      }
      if (process.env.PHRASE_SCREENSHOTS)
        await page.screenshot({
          path:
            (process.env.PHRASE_SCREENSHOT_DIR || 'dist') +
            '/' +
            screen +
            '-' +
            width +
            '-' +
            (result.dark ? 'dark' : 'light') +
            '.png',
        })
      if (modal) break
      await page.click('#theme')
    }
  }
  if (original) await page.setViewportSize(original)
}

export async function checkTools(page) {
  await navigate(page, 'Tools')
  const tools = page.locator('#toolsPage')
  const button = (name) =>
    tools.getByRole('button', { name, exact: typeof name === 'string' })
  const shape = button(/^Shape 2,/)
  await shape.click()
  assert.equal(await shape.getAttribute('aria-pressed'), 'true')
  await button(/Show shape 2 on fretboard/).click()
  const neck = tools.locator('.tp-neck')
  assert.equal(await neck.getByRole('button').count(), 102)
  assert.ok((await neck.locator('[data-kind="grip"]').count()) > 0)
  await button(/^Scales/).click()
  await tools.getByLabel('Scale', { exact: true }).selectOption({ index: 1 })
  await button(/Show scale on fretboard/).click()
  assert.equal(await neck.locator('[data-kind="grip"]').count(), 0)
  await button('Intervals').click()
  await button(/String 6 \/ Fret 5$/).click()
  await tools
    .locator('.tp-foot')
    .getByText(/String 6 \/ Fret 5$/)
    .waitFor()
  await checkLayout(page, 'tools', neck)
  await button(/^Tuner/).click()
  await tools.getByLabel('A4 reference').selectOption({ label: '442 Hz' })
  await tools.getByLabel(/Five-second tuning history/).waitFor()
  assert.equal(await button('Auto').getAttribute('aria-pressed'), 'true')
  await button('A2').click()
  await tools.getByText('Target 110.50 Hz').waitFor()
  await button('Auto').click()
  assert.equal(await button('A2').getAttribute('aria-pressed'), 'false')
}

export function libraryItem(dialog, name) {
  return dialog.locator('.lib-item').filter({ hasText: name })
}

export async function chooseRig(page, name) {
  await page.locator('#rig').click()
  const dialog = page.getByRole('dialog', { name: 'Choose a rig' })
  await libraryItem(dialog, name).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('#rig').getByText(name, { exact: true }).waitFor()
}

async function organizeTake(page, ids) {
  const dialog = page.getByRole('dialog')
  const button = (name) => dialog.getByRole('button', { name, exact: true })
  const item = libraryItem(dialog, 'Alignment test')
  await item.waitFor()
  assert.equal(await libraryItem(dialog, 'Pulse test').count(), 0)
  await button('Favorite Alignment test').click()
  await dialog
    .getByRole('button', { name: 'Favorite Alignment test', pressed: true })
    .waitFor()
  await button('Move Alignment test').click()
  for (const name of ['Sessions', 'Edits']) {
    await button('+ Folder').click()
    await dialog.getByLabel('Folder name').fill(name)
    await button('Create').click()
    await dialog.locator('.lib-path').getByText(name, { exact: true }).waitFor()
  }
  await button('Move here').click()
  await item.getByText('My library / Sessions / Edits').waitFor()
  await button('Favorites').click()
  await item.waitFor()
  await button('Recordings').click()
  await dialog.getByRole('searchbox').fill('Alignment')
  await checkLayout(page, 'library', item)
  await item.click()
  await dialog.waitFor({ state: 'hidden' })
  await checkLibrary(page, ids)
}

export async function checkLibrary(page, { take }) {
  const state = await page.evaluate(() =>
    window.phrase.library({ action: 'state' }),
  )
  const parent = state.folders.find((f) => f.name === 'Sessions' && !f.parent)
  const child = state.folders.find(
    (f) => f.name === 'Edits' && f.parent === parent.id,
  )
  assert.equal(state.locations[take], child.id)
  assert.ok(state.favorites.includes(take))
  assert.ok(state.recent.includes(take))
}

export async function checkJam(page) {
  await navigate(page, 'Jam')
  const hero = page.getByTitle('Open rig library')
  await hero.click()
  const dialog = page.getByRole('dialog', { name: 'Choose a rig' })
  await libraryItem(dialog, 'Three snapshots').click()
  await hero.getByText('Three snapshots').waitFor()
  const scenes = page.getByRole('group', { name: 'Scenes' })
  await scenes.getByRole('button', { name: 'Second' }).click()
  await scenes.getByRole('button', { name: 'Second', pressed: true }).waitFor()
  await checkLayout(page, 'jam', page.locator('.jam-bar'))
  await page.getByTitle('Expand live pitch').click()
  await page.locator('.jam-monitor[aria-expanded=true]').waitFor()
  assert.equal(await hero.count(), 0)
  await page.getByRole('button', { name: 'Record', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await hero.waitFor()
  assert.equal(await page.locator('.jam-wave').count(), 2)
  assert.equal(await page.locator('.jam-axis').count(), 1)
  await page.getByTitle('Open backing track library').click()
  await closeAudio(page)
  await navigate(page, 'Rig')
  await page
    .locator('#memories')
    .getByRole('button', { name: 'Second', pressed: true })
    .waitFor()
  await checkLayout(page, 'rig', page.locator('#tonebar'))
}

export async function closeAudio(page) {
  const dialog = page.getByRole('dialog', { name: 'Audio', exact: true })
  await dialog.getByRole('button', { name: 'Rescan' }).waitFor()
  assert.equal(await dialog.getByRole('combobox').count(), 5)
  await dialog.getByRole('button', { name: 'Close audio settings' }).click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#audioV').getAttribute('data-state'), 'idle')
}

export async function checkStudio(page, ids) {
  await navigate(page, 'Studio')
  const studio = page.getByRole('region', { name: 'Studio' })
  const open = studio.getByRole('button', { name: /^Library/ })
  await open.click()
  const dialog = page.getByRole('dialog')
  await checkLayout(page, 'library', libraryItem(dialog, 'Alignment test'))
  await dialog.getByRole('button', { name: 'Close library' }).click()
  await page.click('#theme')
  await open.click()
  await organizeTake(page, ids)
  await page.click('#theme')
  const wet = studio.getByRole('slider', { name: 'Wet guitar cursor' })
  const clips = wet.locator('.st-clip')
  await clips.first().waitFor()
  await checkLayout(page, 'studio', studio.locator('.st-foot'))
  for (const [name, value] of [
    ['Wet guitar pan', 0],
    ['Wet guitar level', 75],
    ['Master', 80],
  ]) {
    const control = studio.getByRole('slider', { name, exact: true })
    await control.press('End')
    assert.notEqual(Number(await control.inputValue()), value)
    await control.dblclick({ position: { x: 12, y: 12 } })
    assert.equal(Number(await control.inputValue()), value)
  }
  const pinch = async (target, deltaY) =>
    target.evaluate((el, deltaY) => {
      const box = el.getBoundingClientRect()
      el.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY,
          clientX: box.x + box.width * 0.4,
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
        }),
      )
    }, deltaY)
  const initialLane = await wet.boundingBox()
  await pinch(wet, -20)
  const zoomed = await wet.boundingBox()
  assert.ok(
    zoomed.width > initialLane.width && zoomed.height === initialLane.height,
  )
  assert.ok(
    Math.abs(
      zoomed.x + 0.4 * zoomed.width - initialLane.x - 0.4 * initialLane.width,
    ) < 2,
  )
  await pinch(wet, 40)
  await studio.getByRole('button', { name: 'Editing guide' }).focus()
  await page.keyboard.press('Space')
  await studio.getByText(/Choose an output/).waitFor({ timeout: 3000 })
  await wet.press('Home')
  await wet.press('Shift+ArrowRight')
  await studio.getByRole('button', { name: 'Create loop' }).click()
  const cut = page.getByRole('dialog', { name: 'Create loop' })
  assert.equal(await cut.getByLabel('End milliseconds').inputValue(), '100')
  await cut.getByLabel('Start plus 1 ms').click()
  assert.equal(await cut.getByLabel('Start milliseconds').inputValue(), '1')
  await page.evaluate(() => {
    window.AudioContext = class extends AudioContext {
      constructor(options) {
        super({ ...options, sinkId: { type: 'none' } })
      }
    }
  })
  await page.keyboard.press('Space')
  await cut.getByRole('button', { name: 'Stop preview' }).waitFor()
  await page.waitForFunction(
    () =>
      parseFloat(document.querySelector('.loop-row output').textContent) > 0.01,
  )
  await page.keyboard.press('Space')
  await cut.getByRole('button', { name: 'Preview loop' }).waitFor()
  const wave = cut.locator('.loop-wave')
  await pinch(wave, -20)
  await page.waitForFunction(
    () => document.querySelector('.loop-wave svg').viewBox.baseVal.width < 1200,
  )
  await cut.getByLabel('Close loop editor').click()
  await studio.getByLabel('Clear selection').click()
  await wet.press('Home')
  await wet.press('ArrowRight')
  await wet.press('Enter')
  assert.equal(await clips.count(), 2)
  await studio.getByRole('button', { name: /Undo/ }).click()
  assert.equal(await clips.count(), 1)
  const handle = wet.getByTitle('Fade in')
  await handle.hover()
  const box = await handle.boundingBox()
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, {
    steps: 8,
  })
  await page.mouse.up()
  assert.equal(await page.evaluate(() => window.getSelection().toString()), '')
  await clips.click()
  await studio.getByRole('button', { name: 'Split', exact: true }).click()
  assert.equal(await clips.count(), 2)
  await studio.getByRole('button', { name: 'Mute Backing' }).click()
  await studio.getByLabel('Recording name').fill('Studio pass')
  await studio
    .getByTitle('Save project and reuse the original recordings')
    .click()
  await page.locator('.lib-path').getByText('Edits').waitFor()
  await page.getByRole('button', { name: 'Choose folder' }).click()
  await studio.getByText(/Saved project in Library/).waitFor()
  await checkMix(page, ids)
  console.log(
    'Studio clip editing, Library move, favorites and reference-only project saved',
  )
}

export async function checkMix(page, ids) {
  const { project, rate, lengths, signal } = await page.evaluate(async () => {
    const list = await window.phrase.library({ action: 'list' })
    const mix = list.find((item) => item.name === 'Studio pass')
    const { rate, channels } = await window.phrase.readAudio({
      id: mix.id,
      track: 'mix',
    })
    return {
      project: mix.data.project,
      rate,
      lengths: channels.map((ch) => ch.length),
      signal: channels.every(
        (ch) => ch.every(Number.isFinite) && ch.some((x) => Math.abs(x) > 0.01),
      ),
    }
  })
  assert.deepEqual(lengths, [2 * rate, 2 * rate])
  assert.ok(signal)
  for (const track of project.tracks) {
    const clips = track.takes[project.take]
    assert.equal(clips.length, track.source === 'wet' ? 2 : 1)
    for (const clip of clips)
      assert.equal(
        clip.id,
        track.source === 'original' ? ids.backing : ids.take,
      )
    if (track.source === 'wet') assert.ok(clips[0].fadeIn > 0)
  }
  assert.deepEqual(
    project.tracks.map((t) => t.source),
    ['dry', 'wet', 'original'],
  )
}

export async function checkPractice(page) {
  await navigate(page, 'Practice')
  const view = page.locator('.pv')
  const button = (name) =>
    view.getByRole('button', { name, exact: typeof name === 'string' })
  await button(/^Bend/).click()
  await view.getByLabel('Bend pattern').selectOption('2')
  await view.locator('.pvTitle').getByText('Whole step').waitFor()
  await button(/← Practice/).click()
  await button(/^Timing/).click()
  await view.getByLabel('Subdivision').selectOption('3')
  await view.locator('.pvTitle').getByText('Triplets').waitFor()
  await button(/← Practice/).click()
  await button(/^All recordings/).click()
  const dialog = page.getByRole('dialog')
  await libraryItem(dialog, 'Studio pass').click()
  await view.getByRole('heading', { name: 'Studio pass' }).waitFor()
  const tempo = view.getByRole('spinbutton')
  await tempo.fill('90')
  await tempo.press('Enter')
  await button('Extract notes').click()
  await view.getByText('Recording · 90 BPM').waitFor()
  await checkLayout(page, 'practice', view.locator('.pvChart'))
  await button('Save exercise').click()
  await dialog.getByLabel('Exercise name').fill('Pitch check')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await page.locator('.lib-path').getByText('Exercises').waitFor()
  await page.getByRole('button', { name: 'Choose folder' }).click()
  await view.getByText('Saved to Exercises.').waitFor()
  await button('Tempo').click()
  await tempo.fill('120')
  await tempo.press('Enter')
  assert.equal(await tempo.inputValue(), '120')
  const volume = view.getByLabel('Listen and click volume')
  await button('Mute').click()
  assert.equal(await volume.inputValue(), '-60')
  await button('Unmute').click()
  await volume.press('ArrowLeft')
  assert.equal(await volume.inputValue(), '-25')
  // Route Chromium preview to the silent sink, never the system output.
  await page.evaluate(() => {
    window.AudioContext = class extends AudioContext {
      constructor(options) {
        super({ ...options, sinkId: { type: 'none' } })
      }
    }
  })
  await button('Listen').click()
  await page.waitForFunction(
    () =>
      Number(document.querySelector('[aria-label="Exercise position"]').value) >
      0.1,
  )
  await page.keyboard.press('Space')
  await button('Listen').waitFor()
  const position = view.getByLabel('Exercise position')
  await position.press('ArrowRight')
  assert.ok(Number(await position.inputValue()) > 0)
  await button('Rewind').click()
  assert.equal(await position.inputValue(), '0')
  await button('Start').click()
  await closeAudio(page)
  console.log(
    'Practice bend, timing, Studio transcription, save and silent preview OK',
  )
}

async function openFromLibrary(page, section, item, destination) {
  await page.getByRole('button', { name: 'Open library', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Library', exact: true })
  await dialog.getByRole('button', { name: section, exact: true }).click()
  await libraryItem(dialog, item).click()
  await dialog.waitFor({ state: 'hidden' })
  // The selection itself must navigate. No tab click or secondary picker.
  await page
    .getByRole('navigation', { name: 'Main' })
    .locator('[aria-current="page"]')
    .filter({ hasText: destination })
    .waitFor()
}

export async function reopenLibrary(page, ids) {
  await openFromLibrary(page, 'Exercises', 'Pitch check', 'Practice')
  await page.locator('.pvTitle').getByText('Pitch check').waitFor()
  const list = await page.evaluate(() =>
    window.phrase.library({ action: 'list' }),
  )
  const exercise = list.find(
    (item) => item.kind === 'exercise' && item.name === 'Pitch check',
  )
  const mix = list.find((item) => item.name === 'Studio pass')
  assert.equal(exercise.data.recording, mix.id)
  assert.equal(exercise.bpm, 90)
  assert.ok(exercise.data.piece.notes.some((note) => note.m === 64))
  assert.equal(list.find((item) => item.id === ids.take).folder, mix.folder)
  await page.getByRole('button', { name: /← Practice/ }).click()
  await page.getByRole('button', { name: /Browse saved exercises/ }).click()
  await libraryItem(page.getByRole('dialog'), 'Pitch check').click()
  await page.locator('.pvTitle').getByText('Pitch check').waitFor()
  console.log('Practice restored the saved recording exercise from Library')
  await openFromLibrary(page, 'Recordings', 'Studio pass', 'Studio')
  const studio = page.getByRole('region', { name: 'Studio' })
  const wet = studio.getByRole('slider', { name: 'Wet guitar cursor' })
  await wet
    .locator('.st-clip')
    .nth(1)
    .waitFor()
    .catch(async (error) => {
      console.error(
        'Studio after selection',
        await studio.getByLabel('Recording name').inputValue(),
        await studio.locator('.st-clip').count(),
        await studio.locator('[role=status]').innerText(),
      )
      throw error
    })
  assert.equal(
    await studio.getByLabel('Recording name').inputValue(),
    'Studio pass',
  )
  assert.equal(await wet.locator('.st-clip').count(), 2)
  assert.equal(
    await studio
      .getByRole('button', { name: 'Mute Backing' })
      .getAttribute('aria-pressed'),
    'true',
  )
  console.log(
    'Direct Library opening after restart: Studio edits and Practice exercise OK',
  )
  await navigate(page, 'Rig')
}

// Observe just the mounted Jam canvas. Delegate all drawing to Chromium.
export async function checkLivePitch(app, page) {
  await navigate(page, 'Jam')
  const monitor = page.locator('.jam-monitor')
  const canvas = monitor.locator('canvas')
  for (const wide of [false, true]) {
    if (wide) await monitor.click()
    assert.equal(await monitor.getAttribute('aria-expanded'), String(wide))
    await canvas.evaluate((canvas) => {
      const ctx = canvas.getContext('2d')
      const frames = (canvas.frames = [])
      for (const method of ['clearRect', 'rect', 'fillText']) {
        const draw = ctx[method]
        ctx[method] = function (...args) {
          if (method === 'clearRect') frames.push({ rows: [] })
          const frame = frames.at(-1)
          if (method === 'rect') frame.middle = args[1] + args[3] / 2
          if (method === 'fillText') frame.rows.push([args[0], args[2]])
          return draw.apply(this, args)
        }
      }
    })
    const play = async (midi, name) => {
      await app.evaluate((_, midi) => {
        const prev = globalThis.pitchSignal
        globalThis.pitchSignal = {
          midi,
          onset: true,
          startTime: performance.now(),
          startFrame: prev?.frame ?? 48000,
        }
      }, midi)
      await page.waitForFunction((name) => {
        const canvas = document.querySelector('.jam-monitor canvas')
        const last = canvas.frames.at(-1)
        return (
          canvas.parentElement.textContent.includes(name) &&
          last?.rows.some(
            ([label, y]) => label === name && Math.abs(y - last.middle) < 0.4,
          )
        )
      }, name)
    }
    await play(45, 'A2')
    // Sample actual accent pixels along A2, excluding the label gutter and tuner.
    const samples = await canvas.evaluate(async (canvas) => {
      const ctx = canvas.getContext('2d')
      const ratio = canvas.width / canvas.clientWidth
      const points = []
      for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve, 220))
        const middle = canvas.frames.at(-1).middle
        const row = ctx.getImageData(
          0,
          Math.floor(middle * ratio),
          canvas.width,
          1,
        ).data
        const xs = []
        for (let x = Math.ceil(42 * ratio); x < canvas.width; x++)
          if (row[x * 4] - row[x * 4 + 1] > 75 && row[x * 4 + 3] > 120)
            xs.push(x / ratio)
        points.push({
          left: xs[0],
          right: xs.at(-1),
          time: performance.now(),
          width: canvas.clientWidth,
        })
      }
      return points
    })
    for (const [i, p] of samples.entries()) {
      assert.ok(p.right > p.width * 0.95, JSON.stringify(samples))
      if (i) assert.ok(p.left < samples[i - 1].left, JSON.stringify(samples))
    }
    const first = samples[0],
      last = samples.at(-1)
    const speed = ((first.left - last.left) * 1000) / (last.time - first.time)
    assert.ok(
      Math.abs(speed - (first.width - 49) / 8) < first.width * 0.025,
      JSON.stringify(samples),
    )
    await play(71, 'B4')
    const bounds = await monitor.boundingBox()
    const viewport = page.viewportSize()
    assert.ok(
      bounds.x >= 0 &&
        bounds.y >= 0 &&
        bounds.x + bounds.width <= viewport.width + 1 &&
        bounds.y + bounds.height <= viewport.height + 1,
    )
    if (process.env.PHRASE_SCREENSHOTS)
      await page.screenshot({
        path:
          (process.env.PHRASE_SCREENSHOT_DIR || 'dist') +
          '/pitch-' +
          (wide ? 'expanded' : 'normal') +
          '.png',
      })
    await play(45, 'A2')
    const frames = await canvas.evaluate((canvas) => {
      const ctx = canvas.getContext('2d')
      for (const method of ['clearRect', 'rect', 'fillText']) delete ctx[method]
      const frames = canvas.frames
      delete canvas.frames
      return frames
    })
    const names = [
      'C',
      'C♯',
      'D',
      'E♭',
      'E',
      'F',
      'F♯',
      'G',
      'A♭',
      'A',
      'B♭',
      'B',
    ]
    const centers = frames.map(({ rows, middle }) => {
      assert.ok(rows.length >= 4)
      const notes = rows.map(([name]) => {
        const [, pitch, octave] = name.match(/^([A-G][♯♭]?)(-?\d+)$/)
        assert.ok(names.includes(pitch))
        return (Number(octave) + 1) * 12 + names.indexOf(pitch)
      })
      const gap = rows[0][1] - rows[1][1]
      assert.ok(gap > 0)
      for (let i = 1; i < rows.length; i++) {
        assert.equal(notes[i] - notes[i - 1], 1, JSON.stringify(rows))
        assert.ok(Math.abs(rows[i - 1][1] - rows[i][1] - gap) < 0.01)
      }
      return notes[0] + (rows[0][1] - middle) / gap
    })
    const peak = centers.indexOf(Math.max(...centers))
    assert.ok(Math.abs(centers[peak] - 71) < 0.05)
    for (const path of [
      centers.slice(0, peak + 1),
      centers.slice(peak).reverse(),
    ]) {
      assert.ok(Math.abs(path[0] - 45) < 0.05)
      assert.ok(path.filter((x) => x > 46 && x < 70).length >= 5)
      for (let i = 1; i < path.length; i++) {
        const step = path[i] - path[i - 1]
        assert.ok(step >= -0.05 && step < 6, 'Unexpected pitch jump: ' + step)
      }
    }
    console.log(
      'Jam pitch A2 → B4 → A2',
      wide ? 'expanded' : 'normal',
      frames.length,
      'frames',
      Math.round(speed),
      'px/s left',
    )
    await app.evaluate(() => {
      delete globalThis.pitchSignal
    })
  }
  await page.keyboard.press('Escape')
  await navigate(page, 'Rig')
}

export async function checkPracticeFinish(app, page) {
  await navigate(page, 'Practice')
  const view = page.locator('.pv')
  const button = (name) => view.getByRole('button', { name, exact: true })
  await view.getByRole('button', { name: /Write an exercise/ }).click()
  await view.getByLabel('Name', { exact: true }).fill('A2 check')
  await view.getByLabel('Notes', { exact: true }).fill('A2:0.25')
  await button('Open exercise').click()
  await app.evaluate(() => {
    globalThis.pitchSignal = {
      practice: true,
      frame: Math.floor(performance.now() * 48),
      midi: 45,
      onset: true,
    }
  })
  try {
    await button('Rewind').focus()
    await page.keyboard.press('Space')
    await button('Pause').waitFor()
    await page.keyboard.press('Space')
    await view
      .locator('.pvHot')
      .filter({ hasText: /Start|Resume/ })
      .waitFor()
    await page.keyboard.press('Space')
    const summary = page.getByRole('dialog', { name: 'Exercise finished' })
    await summary.waitFor()
    if (process.env.PHRASE_SCREENSHOTS)
      await page.screenshot({
        path:
          (process.env.PHRASE_SCREENSHOT_DIR || 'dist') +
          '/practice-finished.png',
      })
    const feedback = await summary.locator('#pvFeedback').innerText()
    assert.match(feedback, /1 of 1 note/)
    assert.match(feedback, /\b0 cents/)
    await summary.getByRole('button', { name: 'Review' }).click()
    await summary.locator('#pvDetails section').waitFor()
    await summary.getByRole('button', { name: 'Try again' }).click()
    await summary.waitFor({ state: 'hidden' })
    await summary.waitFor()
    await summary.getByRole('button', { name: 'Close' }).click()
    console.log('Practice completed twice:', feedback)
  } finally {
    await app.evaluate(() => {
      delete globalThis.pitchSignal
    })
  }
  await navigate(page, 'Rig')
}

// Replace only the transport IPC entry in this isolated Electron process.
// The production media store owns the draft journal, splicing and WAV paths.
// The test writer supplies distinguishable mono data instead of opening devices.
async function installJamWriter(app) {
  await app.evaluate(({ app, ipcMain }, source) => {
    const require = process.getBuiltinModule('module').createRequire(source)
    const { writeFile } = require('node:fs/promises')
    const { encodeWav } = require('./media-wav.mjs')
    const { join } = require('node:path')
    const { reamp } = require('./reamp.mjs')
    const root = app.getPath('userData')
    const exe = app.isPackaged
      ? join(process.resourcesPath, 'phrase_live')
      : join(app.getAppPath(), '../../build/phrase_live')
    const media = require('./media.mjs').createMedia(
      root,
      undefined,
      (options) => reamp(exe, join(root, 'Models'), options),
    )
    const rate = 48000
    const transport = (globalThis.jamTransport = {
      position: 0,
      duration: 0,
      playing: false,
      recording: false,
      recordStart: 0,
      recordSeconds: 0,
      repeat: false,
      volume: 0.7,
      click: false,
      clickVolume: 0.3,
      bpm: 120,
      beats: 4,
      beat: 0,
      loopVolume: 0.7,
      loopState: 'empty',
      loopSeconds: 0,
      peaks: [],
    })
    const actions = (globalThis.jamActions = [])
    let pass = 0
    async function request(cmd) {
      if (cmd.op === 'meters') return { rate }
      switch (cmd.action) {
        case 'record': {
          pass++
          const seconds = pass === 1 ? 4 : 0.5
          if (cmd.wetPath) throw Error('Expected a dry-only writer')
          const channels = [new Float32Array(seconds * rate).fill(pass / 8)]
          await writeFile(cmd.dryPath, await encodeWav({ rate, channels }), {
            flag: 'wx',
          })
          transport.snapshot = {
            // Distinct wet levels for the original take and the punched section.
            patch: {
              version: 1,
              nodes: [
                { id: 'silent', model: 'splitter', a: 'input', mute: true },
                {
                  id: 'mix',
                  model: 'mixer',
                  a: 'input',
                  b: 'silent',
                  balance: pass === 1 ? 0.5 : 0.25,
                },
              ],
              output: 'mix',
            },
            block: 64,
            events: [],
            inputGain: 0,
          }
          Object.assign(transport, {
            recording: true,
            recordStart: transport.position,
            recordSeconds: seconds,
            peaks: [0.125, 0.125],
          })
          break
        }
        case 'finish':
          transport.recording = false
          transport.position += transport.recordSeconds
          break
        case 'loop':
          if (cmd.command === 'seek') transport.loopPosition = cmd.seconds
          else {
            transport.loopState = {
              record: 'recording',
              play: 'playing',
              stop: 'stopped',
            }[cmd.command]
            transport.loopSeconds = 4
          }
          break
        case 'config':
          if ('click' in cmd) transport.click = cmd.click
          break
        case 'load':
          transport.position = 0
          transport.duration = 2
          break
        case 'seek':
          transport.position = cmd.seconds
          break
        case 'pause':
          transport.playing = false
          break
        default:
          throw Error('Unexpected transport command: ' + cmd.action)
      }
      return { transport: { ...transport } }
    }
    ipcMain.removeHandler('transport')
    ipcMain.handle('transport', (_, data) => {
      actions.push(data)
      return media.transport(data, request)
    })
  }, process.cwd() + '/smoke-v2.mjs')
}

async function checkPunch(page, id, offset) {
  const results = await page.evaluate(
    async ({ id, offset }) => {
      const checks = []
      for (const track of ['dry', 'wet']) {
        const { rate, channels } = await window.phrase.readAudio({ id, track })
        const start = Math.round(offset * rate)
        const wrong = channels[0].findIndex((v, i) => {
          const punched = i >= start && i < start + rate / 2
          const dry = punched ? 0.25 : 0.125
          const wet = dry * (punched ? 0.75 : 0.5)
          return v !== (track === 'dry' ? dry : wet)
        })
        checks.push([track, rate, channels.length, channels[0].length, wrong])
      }
      return checks
    },
    { id, offset },
  )
  for (const [track, ...details] of results)
    assert.deepEqual(details, [48000, 1, 192000, -1], 'Jam overwrite ' + track)
}

export async function checkJamRecording(app, page, ids) {
  await installJamWriter(app)
  await navigate(page, 'Jam')
  const jam = page.locator('.jam-page')
  const button = (name) => jam.getByRole('button', { name, exact: true })
  const name = jam.getByLabel('Take name')
  const cursor = jam.getByRole('slider', { name: 'Take position' })
  const actions = () => app.evaluate(() => globalThis.jamActions)
  const library = (action) =>
    page.evaluate((action) => window.phrase.library({ action }), action)
  const before = await library('list')
  const looper = jam.locator('.jam-loop')
  await looper.getByRole('button', { name: 'Record loop' }).click()
  await looper.getByText('Finish', { exact: true }).waitFor()
  await page.keyboard.press('Space')
  await looper.getByText('Overdub', { exact: true }).waitFor()
  await page.keyboard.press('Space')
  await looper.getByText('Resume', { exact: true }).waitFor()
  const seekLoop = looper.getByLabel('Loop position')
  await seekLoop.press('ArrowRight')
  await page.waitForFunction(
    () => document.querySelector('.loop-clock input').value === '0.001',
  )
  await page.keyboard.press('Space')
  await looper.getByText('Overdub', { exact: true }).waitFor()
  await page.keyboard.press('Space')
  await looper.getByText('Resume', { exact: true }).waitFor()
  assert.deepEqual(
    (await actions()).filter((c) => c.action === 'loop').map((c) => c.command),
    ['record', 'play', 'stop', 'seek', 'play', 'stop'],
  )
  await button('Toggle metronome').click()
  await jam
    .getByRole('button', { name: 'Toggle metronome', pressed: true })
    .waitFor()
  await page.keyboard.press('Space')
  await jam
    .getByRole('button', { name: 'Toggle metronome', pressed: false })
    .waitFor()
  const recorder = jam.locator('.jam-recorder button')
  assert.equal(await recorder.count(), 1)
  const idle = await recorder.boundingBox()
  await button('Record').click()
  await button('Stop recording').waitFor()
  assert.deepEqual(await recorder.boundingBox(), idle)
  await button('Stop recording').click()
  await name.waitFor()
  assert.deepEqual(await library('list'), before)
  assert.equal((await library('jamDraft')).duration, 4)
  await button('Create loop').click()
  const editor = page.getByRole('dialog', { name: 'Create loop' })
  await editor.waitFor()
  assert.equal(await editor.getByLabel('End milliseconds').inputValue(), '4000')
  const wave = await editor.locator('.loop-wave').boundingBox()
  await page.mouse.move(wave.x + 1, wave.y + 10)
  await page.mouse.down()
  await page.mouse.move(wave.x + wave.width / 4, wave.y + 10, { steps: 4 })
  await page.mouse.up()
  assert.ok(
    Math.abs(
      Number(await editor.getByLabel('Start milliseconds').inputValue()) - 1000,
    ) < 10,
  )
  await editor
    .locator('.loop-wave')
    .click({ position: { x: wave.width / 2, y: 20 } })
  assert.ok(
    Math.abs(parseFloat(await editor.locator('output').innerText()) - 2) < 0.02,
  )
  await editor.getByLabel('Close loop editor').click()
  const box = await cursor.boundingBox()
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + (box.width * 4) / 24, y)
  await page.mouse.down()
  await page.mouse.move(box.x + (box.width * 1.5) / 24, y, { steps: 8 })
  await page.mouse.up()
  const offset = Number(await cursor.getAttribute('aria-valuenow'))
  assert.ok(Math.abs(offset - 1.5) < 0.1, 'Dragged to ' + offset)
  await page.keyboard.press('Space')
  await button('Stop recording').waitFor()
  await page.keyboard.press('Space')
  await name.waitFor()
  const records = (await actions()).filter((c) => c.action === 'record')
  assert.deepEqual(
    records.map((c) => [c.jam, c.offset]),
    [
      [true, 0],
      [true, offset],
    ],
  )
  assert.equal((await library('jamDraft')).duration, 4)
  assert.deepEqual(await library('list'), before)
  assert.equal(Number(await cursor.getAttribute('aria-valuenow')), offset + 0.5)
  const previous = await actions()
  await name.fill('Jam')
  await name.press('End')
  await name.press('Space')
  await name.pressSequentially('pass')
  assert.equal(await name.inputValue(), 'Jam pass')
  if (process.env.PHRASE_SCREENSHOTS)
    await page.screenshot({
      path: (process.env.PHRASE_SCREENSHOT_DIR || 'dist') + '/jam-draft.png',
    })
  await button('Save').click()
  const dialog = page.getByRole('dialog', { name: 'Choose a folder' })
  await dialog.locator('.lib-path').getByText('Recordings').waitFor()
  const folders = dialog.getByRole('navigation')
  await folders.getByRole('button', { name: 'Sessions', exact: true }).click()
  await folders.getByRole('button', { name: 'Edits', exact: true }).focus()
  await page.keyboard.press('Space')
  await dialog.locator('.lib-path').getByText('Edits').waitFor()
  assert.deepEqual(await actions(), previous)
  await dialog.getByRole('button', { name: 'Choose folder' }).click()
  await name.waitFor({ state: 'hidden' })
  const after = await library('list')
  assert.equal(after.length, before.length + 1)
  const saved = after.find((a) => a.name === 'Jam pass')
  assert.equal(saved.hasRig, true)
  assert.equal(saved.folder, after.find((a) => a.id === ids.take).folder)
  assert.equal(await library('jamDraft'), null)
  await checkPunch(page, saved.id, offset)
  await jam.getByTitle('Open backing track library').click()
  const picker = page.getByRole('dialog', { name: 'Choose a backing track' })
  await picker.getByRole('button', { name: 'Recordings', exact: true }).click()
  await libraryItem(picker, 'Jam pass').click()
  await jam.getByText('Jam pass', { exact: true }).waitFor()
  await jam.getByTitle('Open backing track library').click()
  await libraryItem(page.getByRole('dialog'), 'Pulse test').click()
  await jam.getByText('Pulse test', { exact: true }).waitFor()
  const backing = jam.getByRole('slider', { name: 'Backing position' })
  const backingBox = await backing.boundingBox()
  await backing.click({
    position: { x: backingBox.width / 4, y: backingBox.height / 2 },
  })
  await page.waitForFunction(
    () =>
      Number(
        document
          .querySelector('[aria-label="Backing position"]')
          .getAttribute('aria-valuenow'),
      ) > 0.4,
  )
  const start = Number(await backing.getAttribute('aria-valuenow'))
  assert.ok(Math.abs(start - 0.5) < 0.02)
  await button('Record').click()
  await button('Stop recording').waitFor()
  await button('Stop recording').click()
  await name.waitFor()
  const draft = await library('jamDraft')
  assert.equal(draft.duration, 0.5)
  assert.equal(draft.data.backingId, ids.backing)
  assert.equal(draft.data.start, start)
  assert.equal(Number(await cursor.getAttribute('aria-valuenow')), 0.5)
  assert.equal(Number(await backing.getAttribute('aria-valuenow')), start + 0.5)
  await cursor.press('Home')
  assert.equal(Number(await cursor.getAttribute('aria-valuenow')), 0)
  assert.equal(Number(await backing.getAttribute('aria-valuenow')), start)
  await navigate(page, 'Tools')
  await navigate(page, 'Jam')
  await name.waitFor()
  assert.equal((await library('jamDraft')).id, draft.id)
  assert.deepEqual(await library('list'), after)
  await button('Discard').click()
  const discard = page.getByRole('dialog', { name: 'Discard draft?' })
  await discard.getByRole('button', { name: 'Cancel' }).click()
  assert.ok(await library('jamDraft'))
  await button('Discard').click()
  await discard.getByRole('button', { name: 'Discard draft' }).click()
  await name.waitFor({ state: 'hidden' })
  assert.equal(await library('jamDraft'), null)
  assert.deepEqual(await library('list'), after)
  await checkPunch(page, saved.id, offset)
  await openFromLibrary(page, 'Recordings', 'Jam pass', 'Studio')
  const studio = page.getByRole('region', { name: 'Studio' })
  await studio.getByText('Wet guitar rendered from the recorded rig').waitFor()
  // Capture only the export payload, never opening a system file picker.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('exportAudio')
    ipcMain.handle('exportAudio', (_, { audio }) => {
      globalThis.studioOutput = {
        rate: audio.rate,
        lengths: audio.channels.map((ch) => ch.length),
        samples: audio.channels.map((ch) => [ch[0], ch[84000], ch.at(-1)]),
      }
    })
  })
  await studio.getByRole('button', { name: 'Export WAV' }).click()
  await studio
    .getByRole('button', { name: 'Export WAV', disabled: false })
    .waitFor()
  const exported = await app.evaluate(() => globalThis.studioOutput)
  assert.equal(exported.rate, 48000)
  assert.deepEqual(exported.lengths, [192000, 192000])
  for (const [first, punch, last] of exported.samples) {
    assert.ok(Math.abs(first - 0.125 * 0.5 * 0.75 * 0.8) < 1e-6)
    assert.ok(Math.abs(punch - 0.25 * 0.75 * 0.75 * 0.8) < 1e-6)
    assert.equal(last, first)
  }
  assert.deepEqual(await library('list'), after)
  console.log(
    'Jam punch, snapshot restore, Studio wet track and stereo export payload OK',
  )
  await navigate(page, 'Rig')
}
