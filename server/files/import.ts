import { extname } from 'node:path'
import type { Attachment, ArtifactKind } from '../../shared/app.ts'
import { canImport } from '../../shared/formats.ts'
import { parseEditable } from './parse.ts'
import { check, MAX_FILE } from './limits.ts'

/** Convert original bytes locally. The indexed text may be only a search excerpt. */
export async function editableFile(
  file: { meta: Attachment; bytes: Buffer; text: string },
  sheet = 0,
  signal?: AbortSignal,
): Promise<{ title: string; kind: ArtifactKind; body: string; notes: string[]; sheets?: string[] }> {
  signal?.throwIfAborted()
  const { meta, bytes } = file
  const name = meta.name.trim()
  check(!meta.image && canImport(name), 'Choose a DOCX, PDF, PPTX, XLSX, CSV, TSV, text or Markdown file.')
  check(
    bytes.length && bytes.length === meta.size && bytes.length <= MAX_FILE,
    'The original file is missing or incomplete. Select it again.',
  )
  const ext = extname(name).slice(1).toLowerCase()
  check(
    Number.isInteger(sheet) && sheet >= 0 && (ext === 'xlsx' || sheet === 0),
    'Select a visible worksheet in this file.',
  )
  const content = await parseEditable(ext, bytes, sheet, signal)
  const base = name.slice(0, -ext.length - 1).trim() || 'Imported file'
  const suffix = content.sheets && content.sheets.length > 1 ? ' — ' + content.sheets[sheet] : ''
  const title = (base.slice(0, Math.max(1, 90 - suffix.length)) + suffix).slice(0, 90).toWellFormed()
  return { title, ...content }
}
