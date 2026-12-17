import { crc32 } from 'node:zlib'
import { AppError } from '../store.ts'
import { check } from './limits.ts'

const invalid = 'Choose a complete, single-frame PNG, JPEG or WebP image up to 8 MB.'
function dimensions(width: number, height: number) {
  check(width > 0 && height > 0, invalid)
  check(
    width <= 8192 && height <= 8192 && width * height <= 24_000_000,
    'Choose an image up to 24 megapixels and 8,192 pixels per side.',
  )
  return width * height
}

function png(data: Buffer) {
  check(data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', invalid)
  let image = false,
    pixels = 0
  for (let pos = 8, count = 0; pos < data.length && ++count <= 8192;) {
    const size = data.readUInt32BE(pos)
    const end = pos + 8 + size
    check(end + 4 <= data.length && data.readUInt32BE(end) === crc32(data.subarray(pos + 4, end)), invalid)
    const chunk = data.toString('latin1', pos + 4, pos + 8)
    if (count === 1) {
      check(chunk === 'IHDR' && size === 13, invalid)
      pixels = dimensions(data.readUInt32BE(pos + 8), data.readUInt32BE(pos + 12))
    } else if (chunk === 'IDAT' && size) image = true
    else if (chunk === 'IEND') {
      check(image && size === 0 && end + 4 === data.length, invalid)
      return pixels
    } else check(chunk !== 'acTL' && chunk !== 'IHDR', invalid)
    pos = end + 4
  }
  throw new AppError(invalid)
}

function jpeg(data: Buffer) {
  check(data.readUInt16BE(0) === 0xffd8 && data.readUInt16BE(data.length - 2) === 0xffd9, invalid)
  let pixels = 0
  for (let pos = 2, count = 0; pos < data.length - 2 && ++count <= 4096;) {
    check(data[pos] === 0xff, invalid)
    while (data[pos] === 0xff) pos++
    const marker = data[pos++]
    const size = data.readUInt16BE(pos)
    check(size >= 2 && pos + size <= data.length - 2, invalid)
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      check(size >= 8 && !pixels, invalid)
      pixels = dimensions(data.readUInt16BE(pos + 5), data.readUInt16BE(pos + 3))
    }
    if (marker === 0xda) {
      check(pixels && size >= 6 && pos + size < data.length - 2, invalid)
      return pixels
    }
    pos += size
  }
  throw new AppError(invalid)
}

function webp(data: Buffer) {
  check(
    data.toString('latin1', 0, 4) === 'RIFF' &&
      data.readUInt32LE(4) === data.length - 8 &&
      data.toString('latin1', 8, 12) === 'WEBP',
    invalid,
  )
  let pixels = 0,
    canvas = ''
  for (let pos = 12, count = 0; pos < data.length;) {
    const kind = data.toString('latin1', pos, pos + 4)
    const size = data.readUInt32LE(pos + 4)
    const p = pos + 8
    pos = p + size + (size % 2)
    check(++count <= 4096 && pos <= data.length && kind !== 'ANIM' && kind !== 'ANMF', invalid)
    if (kind === 'VP8X') {
      check(size === 10 && !(data[p] & 2) && !canvas, invalid)
      const width = data.readUIntLE(p + 4, 3) + 1,
        height = data.readUIntLE(p + 7, 3) + 1
      dimensions(width, height)
      canvas = width + 'x' + height
    } else if (kind === 'VP8 ' || kind === 'VP8L') {
      check(!pixels, invalid)
      let width: number, height: number
      if (kind === 'VP8L') {
        check(size > 5 && data[p] === 0x2f, invalid)
        const bits = data.readUInt32LE(p + 1)
        width = (bits & 0x3fff) + 1
        height = ((bits >>> 14) & 0x3fff) + 1
      } else {
        check(size > 10 && data.readUIntBE(p + 3, 3) === 0x9d012a, invalid)
        width = data.readUInt16LE(p + 6) & 0x3fff
        height = data.readUInt16LE(p + 8) & 0x3fff
      }
      pixels = dimensions(width, height)
      check(!canvas || canvas === width + 'x' + height, invalid)
    }
  }
  check(pixels, invalid)
  return pixels
}

/** Inspect container metadata and return the pixel count for aggregate limits. */
export function validateImage(data: Buffer, mime: string) {
  check(data.length <= 8 * 1024 * 1024 && data.length > 16, invalid)
  try {
    if (mime === 'image/png') return png(data)
    if (mime === 'image/jpeg') return jpeg(data)
    if (mime === 'image/webp') return webp(data)
    throw new AppError(invalid)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(invalid)
  }
}
