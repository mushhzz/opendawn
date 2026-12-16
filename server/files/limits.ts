import { AppError } from '../store.ts'
import type { ArtifactKind } from '../../shared/app.ts'

export const MAX_FILE = 15 * 1024 * 1024
export const MAX_TEXT = 100_000
export const MAX_EDITABLE = 900_000
export const tooLong = 'The editable copy exceeds 900,000 characters. Split the original into smaller files.'
export interface EditableContent {
  kind: ArtifactKind
  body: string
  notes: string[]
  sheets?: string[]
}
export const textWarning = 'Only the first 100,000 characters were indexed.'
export interface DocumentContent {
  text: string
  warning?: string
  previews?: Uint8Array[]
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new AppError(message)
}

// Keep one extra character so callers can distinguish complete from partial text.
export class TextBuffer {
  value = ''
  private readonly limit: number
  constructor(limit = MAX_TEXT) {
    this.limit = limit
  }
  get full() {
    return this.value.length > this.limit
  }
  append(s: string) {
    if (!this.full) this.value += s.slice(0, this.limit + 1 - this.value.length)
  }
}

export function decodeText(bytes: Buffer) {
  try {
    const encoding =
      bytes[0] === 255 && bytes[1] === 254
        ? 'utf-16le'
        : bytes[0] === 254 && bytes[1] === 255
          ? 'utf-16be'
          : 'utf-8'
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
    if (/[\x00-\x08\x0b\x0e-\x1f]/.test(text)) throw new Error()
    return text
  } catch {
    throw new AppError('Use a UTF-8 or UTF-16 text file, a PDF, an Office document or an image.')
  }
}
