import { useSyncExternalStore } from 'react'
import type { Patch } from './graph.ts'
import { d, notice, type Meters, type Options } from './state.ts'
export { pick, assets } from './library.tsx'

import type { PitchReading } from './pitch-reading.ts'
export type PitchPoint = PitchReading & {
  frame: number
  level: number
  onset: boolean
}
export type TransportState = {
  position: number
  duration: number
  playing: boolean
  recording: boolean
  recordError?: string
  recordStart: number
  recordSeconds: number
  repeat: boolean
  volume: number
  click: boolean
  clickVolume: number
  bpm: number
  beats: number
  beat: number
  loopVolume: number
  loopCountdown?: number
  loopBars?: number
  loopBpm?: number
  loopState:
    'counting' | 'empty' | 'recording' | 'playing' | 'overdub' | 'stopped'
  loopSeconds: number
  loopPosition?: number
  peaks: number[]
}
export type AudioState = {
  meters: Meters | null
  pitches: PitchPoint[]
  options: Options | null
  transport: TransportState
  backing: Asset | null
  take: Asset | null
}
export type Kind = 'rig' | 'backing' | 'recording' | 'exercise' | 'loop'
export type Asset = {
  id: string
  name: string
  kind: Kind
  folder?: string
  bpm?: number
  duration?: number
  peaks?: number[]
  data?: any
  tracks?: string[]
  hasRig?: boolean
}

export type Audio = { rate: number; channels: Float32Array[] }
type SaveAsset = Omit<Asset, 'id'> & { id?: string }
export interface AudioBridge {
  library(payload: { action: 'jamDraft' }): Promise<Asset | null>
  library(payload: {
    action: 'jamSave'
    name: string
    folder: string
  }): Promise<Asset>
  library(payload: { action: 'jamDiscard' }): Promise<void>
  library(payload: Record<string, unknown>): Promise<any>
  readAudio(payload: { id: string; track?: string }): Promise<Audio>
  saveAsset(payload: {
    asset: SaveAsset
    audio?: Record<string, Audio>
  }): Promise<Asset>
  exportAudio(payload: { name: string; audio: Audio }): Promise<void>
  reamp(payload: {
    patch: Patch
    samples: Float32Array
    rate: number
  }): Promise<Float32Array>
  transport(command: Record<string, unknown>): Promise<{
    transport: TransportState
    backing?: Asset | null
    take?: Asset | null
  }>
}

function disconnected(): AudioState {
  return {
    meters: null,
    options: null,
    pitches: [],
    backing: null,
    take: null,
    transport: {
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
    },
  }
}

let current = disconnected()
let session = 0
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function publish(next: AudioState) {
  current = next
  for (const listener of listeners) listener()
}
export function getAudio() {
  return current
}
export function useAudio() {
  return useSyncExternalStore(subscribe, getAudio)
}

export function publishAudio(m: Meters | null, o: Options | null) {
  const prev = current.meters
  if (!o || !m || (prev && (m.frames < prev.frames || m.rate !== prev.rate))) {
    session++
    current = disconnected()
  }
  let pitches = current.pitches
  if (m && o) {
    const cutoff = m.frames - 12 * m.rate
    if (m.pitches?.length) {
      const last = pitches.at(-1)?.frame ?? -1
      pitches = pitches.concat(m.pitches.filter((p) => p.frame > last))
    }
    if (pitches.length && pitches[0].frame < cutoff)
      pitches = pitches.filter((p) => p.frame >= cutoff)
  }
  const error = m?.transport?.recordError
  if (error && error !== prev?.transport?.recordError) notice(error)
  publish({
    ...current,
    meters: m,
    options: o,
    pitches,
    transport: m?.transport ?? current.transport,
  })
}

export async function transport(
  command: Record<string, unknown>,
): Promise<void> {
  const start = session
  const result = await window.phrase.transport(
    command.action === 'record'
      ? { ...command, rigId: d.r.id, scene: d.r.scenes[d.r.active].name }
      : command,
  )
  if (start === session) publish({ ...current, ...result })
}

export function openAudio() {
  window.dispatchEvent(new Event('phrase:audio'))
}
export function readAudio(id: string, track?: string) {
  return window.phrase.readAudio({ id, track })
}
export function saveAsset(asset: SaveAsset, audio?: Record<string, Audio>) {
  return window.phrase.saveAsset({ asset, audio })
}
export function exportAudio(name: string, audio: Audio) {
  return window.phrase.exportAudio({ name, audio })
}
export function reamp(patch: Patch, samples: Float32Array, rate: number) {
  return window.phrase.reamp({ patch, samples, rate })
}
