import { posix } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { SaxesParser } from 'saxes'
import { AppError } from '../store.ts'
import { check, MAX_FILE } from './limits.ts'

const invalid = 'Couldn’t read the Office document. Choose a complete, unencrypted DOCX, XLSX or PPTX file.'
const tooBig = 'The expanded document is too large. Choose a smaller Office file.'
const officePart =
  /^(?:word\/(?:document|numbering)\.xml|xl\/(?:(?:workbook|styles|sharedStrings|worksheets\/sheet\d+)\.xml|_rels\/workbook\.xml\.rels)|ppt\/(?:(?:presentation|slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml|_rels\/presentation\.xml\.rels|slides\/_rels\/slide\d+\.xml\.rels))$/

// Read only named OOXML parts, never unpack files on disk. The central index
// gives a declared size, but the inflater enforces it and we verify every CRC.
export function archive(bytes: Buffer) {
  const files = new Map<string, Buffer>()
  try {
    check(bytes.length >= 22 && bytes.length <= MAX_FILE && bytes.readUInt32LE(0) === 0x04034b50, invalid)
    const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    check(end > 0 && end + 22 + bytes.readUInt16LE(end + 20) === bytes.length, invalid)
    const count = bytes.readUInt16LE(end + 10)
    const start = bytes.readUInt32LE(end + 16)
    check(count > 0 && count <= 4096, tooBig)
    check(
      bytes.readUInt32LE(end + 4) === 0 &&
        bytes.readUInt16LE(end + 8) === count &&
        start + bytes.readUInt32LE(end + 12) === end,
      invalid,
    )
    let cursor = start,
      expanded = 0,
      compressed = 0
    for (let i = 0; i < count; i++) {
      const index = cursor
      check(index + 46 <= end && bytes.readUInt32LE(index) === 0x02014b50, invalid)
      const length = bytes.readUInt16LE(index + 28)
      cursor = index + 46 + length + bytes.readUInt16LE(index + 30) + bytes.readUInt16LE(index + 32)
      check(cursor <= end && length <= 1024, invalid)
      const name = bytes.toString('latin1', index + 46, index + 46 + length)
      if (!officePart.test(name)) continue
      const method = bytes.readUInt16LE(index + 10)
      const packed = bytes.readUInt32LE(index + 20)
      const size = bytes.readUInt32LE(index + 24)
      const offset = bytes.readUInt32LE(index + 42)
      expanded += size
      compressed += packed
      check(files.size < 512 && expanded <= 20 * 1024 * 1024 && compressed <= MAX_FILE, tooBig)
      check(!files.has(name) && !(bytes.readUInt16LE(index + 8) & 1) && (method === 0 || method === 8), invalid)
      check(
        offset + 30 < start &&
          bytes.readUInt32LE(offset) === 0x04034b50 &&
          bytes.readUInt16LE(offset + 8) === method,
        invalid,
      )
      check(
        bytes.readUInt16LE(offset + 26) === length &&
          bytes.toString('latin1', offset + 30, offset + 30 + length) === name,
        invalid,
      )
      const data = offset + 30 + length + bytes.readUInt16LE(offset + 28)
      check(data + packed <= start, invalid)
      const compressedData = bytes.subarray(data, data + packed)
      const value =
        method === 8 ? inflateRawSync(compressedData, { maxOutputLength: Math.max(1, size) }) : compressedData
      check(value.length === size && crc32(value) === bytes.readUInt32LE(index + 16), invalid)
      files.set(name, value)
    }
    check(cursor === end && files.size, invalid)
    return files
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(invalid)
  }
}

export type Package = Map<string, Buffer>
type Events = {
  open?: (tag: string, attributes: Record<string, string>) => void
  close?: (tag: string) => void
  text?: (value: string, parent: string) => void
}

export function xml(bytes: Buffer | undefined, handlers: Events) {
  if (!bytes) return
  const parser = new SaxesParser({ xmlns: false })
  const path: string[] = []
  let tags = 0
  parser.on('doctype', () => {
    throw new AppError(invalid)
  })
  parser.on('opentag', (node) => {
    check(++tags <= 600_000 && path.length < 128, tooBig)
    const name = node.name.slice(node.name.lastIndexOf(':') + 1)
    path.push(name)
    handlers.open?.(name, node.attributes)
  })
  // Keep the stack current even when the caller only needs character data.
  parser.on('closetag', () => {
    handlers.close?.(path.pop()!)
  })
  const text = (value: string) => handlers.text?.(value, path.at(-1) || '')
  parser.on('text', text)
  parser.on('cdata', text)
  try {
    const encoding =
      bytes[0] === 255 && bytes[1] === 254
        ? 'utf-16le'
        : bytes[0] === 254 && bytes[1] === 255
          ? 'utf-16be'
          : 'utf-8'
    parser.write(new TextDecoder(encoding, { fatal: true }).decode(bytes)).close()
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(invalid)
  }
}

export function relationships(files: Package, part: string, requireNotes = false) {
  const folder = posix.dirname(part)
  const data = files.get(posix.join(folder, '_rels', posix.basename(part) + '.rels'))
  if (!data) return
  const targets = new Map<string, string>()
  xml(data, {
    open(tag, a) {
      if (tag !== 'Relationship' || !a.Id || !a.Target || a.TargetMode === 'External') return
      const name = posix.resolve('/', folder, a.Target).slice(1)
      if (requireNotes && (a.Type?.endsWith('/notesSlide') || name.startsWith('ppt/notesSlides/')))
        check(
          files.has(name),
          'The presentation references missing speaker notes. Choose a complete PowerPoint file.',
        )
      if (files.has(name)) targets.set(a.Id, name)
    },
  })
  return targets
}
