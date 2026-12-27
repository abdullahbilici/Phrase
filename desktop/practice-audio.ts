import { listenGain, scheduleGuitar } from './practice.ts'
import { speed, stretch, type Lesson } from './practice-source.ts'
import { readAudio } from './v2.ts'

export async function outputId(output: string) {
  if (!output) return ''
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter(
    (d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default',
  )
  const normalize = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/, '')
  const matches = devices.filter(
    (d) => normalize(d.label) === normalize(output),
  )
  if (matches.length !== 1 || !('setSinkId' in AudioContext.prototype))
    throw Error('Check the selected output in Audio settings.')
  return matches[0].deviceId
}
export async function prepare(
  ctx: AudioContext,
  lesson: Lesson,
  bpm: number,
  signal: AbortSignal,
) {
  if (!lesson.recording) return
  const pcm = await readAudio(lesson.recording)
  signal.throwIfAborted()
  const samples = await stretch(pcm, speed(lesson.bpm, bpm), signal)
  signal.throwIfAborted()
  const buffer = ctx.createBuffer(samples.length, samples[0].length, pcm.rate)
  samples.forEach((s, i) => buffer.getChannelData(i).set(s))
  return buffer
}
export function play(
  ctx: AudioContext,
  lesson: Lesson,
  bpm: number,
  offset: number,
  db: number,
  buffer?: AudioBuffer,
  tempo = false,
  reference = true,
) {
  const seconds = 60 / bpm
  const start = ctx.currentTime + 0.08
  const entry = start + (tempo ? 4 * seconds : 0)
  const bus = ctx.createGain()
  bus.connect(ctx.destination)
  bus.gain.value = listenGain(db)
  if (tempo) {
    const pulse = ctx.createBuffer(
      1,
      Math.round(ctx.sampleRate * seconds),
      ctx.sampleRate,
    )
    const data = pulse.getChannelData(0)
    for (let i = 0; i < ctx.sampleRate * 0.035; i++) {
      const t = i / ctx.sampleRate
      data[i] = Math.sin(2 * Math.PI * 1200 * t) * Math.exp(-150 * t)
    }
    const click = ctx.createBufferSource()
    click.buffer = pulse
    click.loop = true
    click.connect(bus)
    click.start(start)
    click.stop(entry + (lesson.piece.length - offset) * seconds)
  }
  let voice: ReturnType<typeof scheduleGuitar> | undefined
  if (reference) {
    if (buffer) {
      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.connect(bus)
      source.start(entry, offset * seconds)
    } else
      voice = scheduleGuitar(
        ctx,
        ctx.destination,
        entry,
        seconds,
        lesson.piece,
        offset,
        db,
      )
  }
  return {
    entry,
    volume(value: number) {
      bus.gain.setTargetAtTime(listenGain(value), ctx.currentTime, 0.008)
      voice?.volume(value)
    },
    stop() {
      voice?.stop()
      bus.gain.setTargetAtTime(0, ctx.currentTime, 0.006)
      setTimeout(() => void ctx.close(), 60)
    },
  }
}
