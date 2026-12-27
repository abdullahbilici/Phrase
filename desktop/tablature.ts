type StringName = 'e' | 'B' | 'G' | 'D'
type Curve = [beat: number, semitones: number][]
type Gesture = {
  endVibrato?: number
  curve?: Curve
  vibrato?: [number, number]
  art?: 'Slide' | 'Hammer-on' | 'Pull-off' | 'Slide in'
  bend?: number
}
export type ExerciseNote = Gesture & {
  i: number
  f: number
  d: number
  b: number
  m: number
  t: number
  string: StringName
}
export type Exercise = {
  title: string
  firstBar: number
  notes: ExerciseNote[]
  length: number
}
