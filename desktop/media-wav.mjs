import { setImmediate as yieldTurn } from 'node:timers/promises'

export const maxBytes = 512 * 1024 ** 2
function check(ok) {
  if (!ok) throw Error('Invalid or unsupported WAV audio')
}
function format(rate, count, frames) {
  check(
    Number.isInteger(rate) &&
      rate >= 8000 &&
      rate <= 384000 &&
      (count === 1 || count === 2) &&
      Number.isInteger(frames) &&
      frames > 0 &&
      frames * count * 4 + 44 <= maxBytes,
  )
}

export async function encodeWav({ rate, channels }) {
  check(Array.isArray(channels))
  const n = channels[0]?.length,
    c = channels.length
  format(rate, c, n)
  for (const channel of channels)
    check(channel instanceof Float32Array && channel.length === n)
  const b = Buffer.alloc(44 + n * c * 4)
  floatHeader(rate, c, n).copy(b)
  for (let i = 0, p = 44; i < n; i++) {
    if ((i & 262143) === 0) await yieldTurn()
    for (let j = 0; j < c; j++, p += 4) {
      const v = channels[j][i]
      check(Number.isFinite(v))
      b.writeFloatLE(v, p)
    }
  }
  return b
}

export function floatHeader(rate, c, n) {
  const bytes = n * c * 4
  check(bytes <= 0xffffffff - 36)
  const b = Buffer.alloc(44)
  b.write('RIFF')
  b.writeUInt32LE(bytes + 36, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(3, 20)
  b.writeUInt16LE(c, 22)
  b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate * c * 4, 28)
  b.writeUInt16LE(c * 4, 32)
  b.writeUInt16LE(32, 34)
  b.write('data', 36)
  b.writeUInt32LE(bytes, 40)
  return b
}

function header(b, fileSize, interrupted = false) {
  check(
    b.length >= 44 &&
      (b.toString('latin1', 0, 4) === 'RIFF' ||
        (interrupted && b.toString('latin1', 0, 4) === 'RF64')) &&
      b.toString('latin1', 8, 12) === 'WAVE',
  )
  const end = interrupted ? fileSize : b.readUInt32LE(4) + 8
  check(end <= fileSize)
  let tag, c, rate, width, stride, offset, size
  for (let p = 12; p + 8 <= Math.min(end, b.length);) {
    const id = b.toString('latin1', p, p + 4),
      length = b.readUInt32LE(p + 4)
    p += 8
    if (interrupted && id === 'data') {
      offset = p
      size = Math.floor((fileSize - p) / 4) * 4
      break
    }
    check(p + length <= end)
    if (id === 'fmt ') {
      check(length >= 16 && tag === undefined && p + length <= b.length)
      tag = b.readUInt16LE(p)
      if (tag === 65534) {
        check(
          length >= 40 &&
            b.toString('hex', p + 26, p + 40) ===
              '000000001000800000aa00389b71',
        )
        tag = b.readUInt16LE(p + 24)
      }
      c = b.readUInt16LE(p + 2)
      rate = b.readUInt32LE(p + 4)
      stride = b.readUInt16LE(p + 12)
      width = b.readUInt16LE(p + 14) / 8
      check(
        stride === width * c &&
          ((tag === 1 && [1, 2, 3, 4].includes(width)) ||
            (tag === 3 && [4, 8].includes(width))),
      )
    } else if (id === 'data') {
      offset = p
      size = length
      break
    }
    p += length + (length & 1)
  }
  const n = size / stride
  check(
    Number.isInteger(n) &&
      n > 0 &&
      c >= 1 &&
      c <= 2 &&
      rate >= 8000 &&
      rate <= 384000,
  )
  return { rate, c, n, offset, width, tag }
}

// Read only a bounded header when browsing. Decode on explicit selection.
export async function inspectAudio(handle) {
  const info = await handle.stat()
  check(info.isFile() && info.size <= maxBytes)
  const block = Buffer.alloc(Math.min(info.size, 65536))
  await readBlock(handle, block, 0, block.length)
  const meta = header(block, info.size)
  format(meta.rate, meta.c, meta.n)
  return meta
}

// The native writer emits mono float WAV. Read in blocks at shutdown so
// memory use remains bounded even when a take spans an entire session.
export async function readBlock(handle, block, position, count) {
  for (let offset = 0; offset < count;) {
    const { bytesRead } = await handle.read(
      block,
      offset,
      count - offset,
      position + offset,
    )
    check(bytesRead > 0)
    offset += bytesRead
  }
}

// Only the native writer's WAVs have data as their final chunk. A killed
// writer may leave both length fields at zero. Never edit a source file.
export async function inspectTake(handle, interrupted = false) {
  const info = await handle.stat()
  check(info.isFile())
  const block = Buffer.alloc(Math.min(info.size, 256 * 1024))
  await readBlock(handle, block, 0, block.length)
  const extended = block.toString('latin1', 0, 4) === 'RF64'
  const { rate, c, n, offset, width, tag } = header(
    block,
    info.size,
    interrupted || extended,
  )
  if (extended && !interrupted) {
    check(
      block.toString('latin1', 12, 16) === 'ds64' &&
        block.readBigUInt64LE(28) === BigInt(n * 4),
    )
  }
  check(c === 1 && width === 4 && tag === 3)
  return { n, rate, offset }
}

export async function takeRange(handle, range, preview = false) {
  const { start, count, interrupted } = range
  const { n, rate, offset } = await inspectTake(handle, interrupted)
  check(
    Number.isSafeInteger(start) &&
      start >= 0 &&
      Number.isSafeInteger(count) &&
      count > 0 &&
      start + count <= n,
  )
  const block = Buffer.alloc(256 * 1024)
  if (!preview) format(rate, 1, count)
  const samples = preview ? null : new Float32Array(count)
  const peaks = preview ? Array(Math.min(count, 1024)).fill(0) : null
  for (let frame = 0; frame < count;) {
    const length = Math.min(block.length / 4, count - frame)
    await readBlock(handle, block, offset + (start + frame) * 4, length * 4)
    for (let i = 0; i < length; i++, frame++) {
      const value = block.readFloatLE(i * 4)
      check(Number.isFinite(value))
      if (samples) samples[frame] = value
      else {
        const k = Math.floor((frame * peaks.length) / count)
        peaks[k] = Math.max(peaks[k], Math.abs(value))
      }
    }
  }
  return preview ? peaks : { rate, channels: [samples] }
}

export async function decodeWav(b) {
  check(b.length <= maxBytes)
  const { rate, c, n, offset, width, tag } = header(b, b.length)
  format(rate, c, n)
  const channels = Array.from({ length: c }, () => new Float32Array(n))
  const scale = 2 ** (width * 8 - 1)
  for (let i = 0, p = offset; i < n; i++) {
    if ((i & 262143) === 0) await yieldTurn()
    for (let j = 0; j < c; j++, p += width) {
      const v =
        tag === 3
          ? width === 4
            ? b.readFloatLE(p)
            : b.readDoubleLE(p)
          : width === 1
            ? (b[p] - 128) / 128
            : b.readIntLE(p, width) / scale
      channels[j][i] = v
      check(Number.isFinite(channels[j][i]))
    }
  }
  return { rate, channels }
}

export async function summary({ rate, channels }) {
  const n = channels[0].length
  const peaks = Array(Math.min(1024, n)).fill(0)
  for (const channel of channels)
    for (let i = 0; i < n; i++) {
      if ((i & 262143) === 0) await yieldTurn()
      const k = Math.floor((i * peaks.length) / n)
      peaks[k] = Math.max(peaks[k], Math.abs(channel[i]))
    }
  return { duration: n / rate, peaks }
}
