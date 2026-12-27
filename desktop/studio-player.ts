import {
  gains,
  renderTrack,
  samplePeak,
  type Project,
  type PCM,
} from './studio-audio.ts'
import { outputId } from './practice-audio.ts'
import type { Options } from './state.ts'

export class Playback {
  readonly ctx = new AudioContext({ latencyHint: 'interactive' })
  private outputs: GainNode[][] = []
  private sources: AudioBufferSourceNode[] = []
  private start = 0
  private master = this.ctx.createGain()
  private monitor = this.ctx.createGain()
  private meters = [this.ctx.createAnalyser(), this.ctx.createAnalyser()]
  private scratch = new Float32Array(4096)
  private lastMonitor = -1
  private output = ''
  private system = false
  private lastMaster = -1
  private lastGain = new Map<GainNode, number>()
  constructor(
    readonly from: number,
    readonly to: number,
    readonly loop: boolean,
  ) {}
  async prepare(
    options: Options,
    system: boolean,
    p: Project,
    pool: Map<string, PCM>,
    overdub = false,
  ) {
    const ctx = this.ctx
    this.output = options.output
    this.system = system
    if (!system && options.output) {
      try {
        const id = await outputId(options.output)
        await (
          ctx as AudioContext & { setSinkId(id: string): Promise<void> }
        ).setSinkId(id)
      } catch {
        throw Error(
          'Cannot verify the Phrase output. Choose System default explicitly or change Audio settings.',
        )
      }
    }
    await ctx.resume()
    if (ctx.state !== 'running') throw Error('Audio output unavailable.')
    this.master.gain.value = 0
    const limiter = ctx.createWaveShaper()
    limiter.curve = new Float32Array([-1, 0, 1])
    // Limit the actual mix before applying the separate monitoring trim.
    // Sample each channel separately so anti-phase peaks cannot disappear.
    const split = ctx.createChannelSplitter(2)
    this.master.connect(split)
    const stereo = ctx.createChannelMerger(2)
    this.meters.forEach((meter, i) => {
      meter.fftSize = this.scratch.length
      split.connect(meter, i)
      meter.connect(stereo, 0, i)
    })
    this.monitor.gain.value = 0
    stereo.connect(limiter).connect(this.monitor).connect(ctx.destination)
    const rate = 48000
    const merger = ctx.createChannelMerger(2)
    merger.connect(this.master)
    this.outputs = p.tracks.map((t) => {
      if ((overdub && t.arm) || !t.takes[p.take].length) return []
      const source = ctx.createBufferSource()
      const frames = Math.round(this.to * rate) - Math.round(this.from * rate)
      source.buffer = ctx.createBuffer(2, frames, rate)
      const channels = [
        source.buffer.getChannelData(0),
        source.buffer.getChannelData(1),
      ]
      renderTrack(p, t, pool, rate, this.from, this.to, channels)
      source.loop = this.loop
      this.sources.push(source)
      const splitter = ctx.createChannelSplitter(2)
      source.connect(splitter)
      return channels.map((_, i) => {
        const gain = ctx.createGain()
        gain.gain.value = 0
        splitter.connect(gain, i).connect(merger, 0, i)
        return gain
      })
    })
    this.update(p, options)
  }
  update(p: Project, options: Options | null) {
    if (!options || options.output !== this.output) return false
    const now = this.ctx.currentTime
    const db = Math.min(this.system ? -12 : 0, options.outputGain)
    const level = p.master / 100
    if (this.lastMonitor !== db) {
      this.monitor.gain.setTargetAtTime(10 ** (db / 20), now, 0.005)
      this.lastMonitor = db
    }
    if (this.lastMaster !== level) {
      this.master.gain.setTargetAtTime(level, now, 0.005)
      this.lastMaster = level
    }
    this.outputs.forEach((nodes, i) => {
      const levels = gains(p, p.tracks[i])
      nodes.forEach((node, j) => {
        if (this.lastGain.get(node) !== levels[j]) {
          node.gain.setTargetAtTime(levels[j], now, 0.005)
          this.lastGain.set(node, levels[j])
        }
      })
    })
    return true
  }
  peak() {
    let peak = 0
    for (const meter of this.meters) {
      meter.getFloatTimeDomainData(this.scratch)
      peak = Math.max(peak, samplePeak(this.scratch))
    }
    return peak
  }
  play() {
    this.start = this.ctx.currentTime
    for (const s of this.sources) s.start(this.start)
  }
  position() {
    const time = this.ctx.currentTime - this.start
    return this.from + (this.loop ? time % (this.to - this.from) : time)
  }
  close() {
    if (this.ctx.state !== 'closed') void this.ctx.close()
  }
}
