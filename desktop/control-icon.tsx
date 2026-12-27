const icons = {
  play: 'M6 3L21 12 6 21Z',
  pause: 'M5 4h5v16H5zM14 4h5v16h-5z',
  stop: 'M5 5H19V19H5Z',
  record: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
  plus: 'M4 12h16M12 4v16',
  minus: 'M4 12h16',
  close: 'M5 5l14 14M5 19L19 5',
  rewind: 'M5 5v14M19 5L8 12l11 7z',
  repeat:
    'M3 11V8a2 2 0 0 1 2-2h15l-3-3m3 3-3 3M21 13v3a2 2 0 0 1-2 2H4l3 3m-3-3 3-3',
  more: 'M4 12h.1m7.9 0h.1m7.9 0h.1',
  folder: 'M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2Z',
  undo: 'M9 4L4 9l5 5M4 9h10a5.5 5.5 0 0 1 0 11h-2',
  redo: 'M15 4l5 5-5 5m5-5H10a5.5 5.5 0 0 0 0 11h2',
  left: 'M20 12H4m7-7-7 7 7 7',
  right: 'M4 12h16m-7-7 7 7-7 7',
  down: 'M6 9l6 6 6-6',
}
export type IconName = keyof typeof icons
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const solid = ['play', 'pause', 'stop', 'record'].includes(name)
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={solid ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={solid ? 0 : name === 'more' ? 3.4 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  )
}
