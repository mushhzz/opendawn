import { decodeText, MAX_FILE, MAX_TEXT, textWarning } from './files/limits.ts'
import { validateImage } from './files/images.ts'
import { parseDocument } from './files/parse.ts'
import { extname } from 'node:path'
import { type Attachment, type ArtifactKind, type Artifact, type ArtifactRevision } from '../shared/app.ts'
import { calculations, valuesOnly } from '../shared/cells.ts'
import { csvRows, toCsv, extension, normalizeFile, plainText, editableSlides } from '../shared/formats.ts'
import { Store, entity, short, AppError } from './store.ts'

export { MAX_FILE }
const mime: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  csv: 'text/csv',
  json: 'application/json',
  txt: 'text/plain',
  md: 'text/markdown',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  html: 'text/html',
}
export { officeText } from './files/office.ts'
export { pdfText } from './files/pdf.ts'

/** Only return cached images for a live attachment. The caller chooses a local model. */
export function readPdfPreviews(store: Store, id: string): string[] {
  if (!store.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='file_previews'").get()) return []
  return store.db
    .prepare('SELECT jpeg FROM file_previews WHERE file=? ORDER BY page LIMIT 3')
    .all(id)
    .map((row) => 'data:image/jpeg;base64,' + Buffer.from(row.jpeg as Uint8Array).toString('base64'))
}

/** Validate and preview a candidate without storing bytes or metadata. */
export async function inspectAttachment(
  rawName: string,
  bytes: Buffer,
  signal?: AbortSignal,
  purpose: 'attachment' | 'import' = 'attachment',
): Promise<{
  meta: Attachment
  bytes: Buffer
  text: string
  previews?: Uint8Array[]
}> {
  const name = rawName
    .replaceAll(/[\\/\u0000-\u001f]+/g, '_')
    .trim()
    .slice(-180)
    .toWellFormed()
  if (!name || !bytes.length || bytes.length > MAX_FILE) throw new AppError('Choose a non-empty file up to 15 MB.')
  const ext = extname(name).slice(1).toLowerCase()
  const type = Object.hasOwn(mime, ext) ? mime[ext] : 'application/octet-stream'
  const image = type.startsWith('image/')
  // Editable PDF imports validate and read all pages in their own worker.
  // The chat preview only sees the first three images, which may be blank.
  if (purpose === 'import' && ext === 'pdf') {
    return { meta: { ...entity(), name, type, size: bytes.length, image, preview: '' }, bytes, text: '' }
  }
  let text = ''
  let warning: string | undefined
  let previews: Uint8Array[] | undefined
  if (image) validateImage(bytes, type)
  else if (['pdf', 'docx', 'xlsx', 'pptx'].includes(ext)) {
    const result = await parseDocument(ext, bytes, signal)
    text = result.text
    warning = result.warning
    previews = result.previews
  } else {
    text = decodeText(bytes)
    if (text.length > MAX_TEXT) warning = textWarning
  }
  if (!image && !previews?.length && !text.trim())
    throw new AppError('No readable text found. Choose a file with text or attach page images.')
  const id = entity()
  const file: Attachment = {
    ...id,
    name,
    type,
    size: bytes.length,
    image,
    preview: short(text || warning || '', 180),
    warning,
  }
  return { meta: file, bytes, text: text.slice(0, MAX_TEXT).toWellFormed(), previews }
}

export async function attach(store: Store, rawName: string, bytes: Buffer) {
  const { meta: file, text, previews } = await inspectAttachment(rawName, bytes)
  store.atomic(() => {
    store.db.prepare('INSERT INTO file_blobs VALUES(?,?,?)').run(file.id, bytes, text)
    if (previews?.length) {
      store.db.exec(
        'CREATE TABLE IF NOT EXISTS file_previews(file TEXT NOT NULL REFERENCES file_blobs(id) ON DELETE CASCADE, page INTEGER NOT NULL, jpeg BLOB NOT NULL, PRIMARY KEY(file,page))',
      )
      const insert = store.db.prepare('INSERT INTO file_previews VALUES(?,?,?)')
      previews.forEach((jpeg, index) => insert.run(file.id, index + 1, jpeg))
    }
    store.put('attachments', file)
  })
  return file
}
export function readFile(store: Store, id: string) {
  const meta = store.need('attachments', id)
  const row = store.db.prepare('SELECT bytes,extracted FROM file_blobs WHERE id=?').get(id)
  if (!row) throw new AppError('File unavailable.', 404)
  return { meta, bytes: Buffer.from(row.bytes as Uint8Array), text: String(row.extracted) }
}
export function version(store: Store, artifact: string, n?: number): ArtifactRevision {
  const file = store.need('artifacts', artifact)
  return store.need('versions', artifact + '@' + (n ?? file.version))
}
// A lightweight, display-only crop of the current revision. Preserve cell
// boundaries and show evaluated values, without caching speaker notes or HTML.
function thumbnail(kind: ArtifactKind, body: string): Artifact['thumbnail'] {
  if (kind === 'slides') {
    const first = editableSlides(body)[0]
    if (first) return { heading: short(plainText(first.title), 80), subtitle: short(plainText(first.body), 110) }
  }
  if (kind === 'sheet' || kind === 'data') {
    const rows = csvRows(body)
    const count = Math.min(4, rows[0]?.length || 0)
    if (!count) return
    const read = calculations(rows)
    return {
      cells: rows.slice(0, 5).map((_, r) => Array.from({ length: count }, (_, c) => short(read(r, c), 18))),
    }
  }
}
export function writeArtifact(
  store: Store,
  base: Pick<Artifact, 'channel' | 'title' | 'kind' | 'task'> & Partial<Pick<Artifact, 'id' | 'version'>>,
  raw: string,
  by: 'you' | 'opendawn',
  input: 'generated' | 'literal' = by === 'opendawn' ? 'generated' : 'literal',
) {
  const existing = base.id ? store.need('artifacts', base.id) : undefined
  if (existing && base.version !== existing.version)
    throw new AppError('A newer version exists. Reopen this file before saving.', 409)
  const body = input === 'generated' ? normalizeFile(raw, base.kind) : raw
  if (!body.trim() || body.length > 900000)
    throw new AppError('File contents must be between 1 and 900,000 characters.')
  if ((base.kind === 'sheet' || base.kind === 'data') && csvRows(body).length > 2000)
    throw new AppError('This editor supports up to 2,000 rows.')
  const artifact: Artifact = {
    ...entity(),
    pinned: false,
    ...existing,
    ...base,
    updatedAt: Date.now(),
    version: (existing?.version || 0) + 1,
    preview: short(plainText(body), 280),
    thumbnail: thumbnail(base.kind, body),
  }
  return store.atomic(() => {
    store.put('artifacts', artifact)
    store.put('versions', {
      ...entity(artifact.id + '@' + artifact.version),
      artifact: artifact.id,
      version: artifact.version,
      body,
      by,
    })
    return artifact
  })
}
function safeTitle(value: string) {
  return (
    value
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/^\.+/, '')
      .trim()
      .slice(0, 90)
      .toWellFormed() || 'Untitled'
  )
}
export function generatedTitle(body: string, kind: ArtifactKind, prompt: string) {
  const first = body.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || body.match(/^#\s+(.+)/m)?.[1]
  const clean = prompt
    .replace(
      /^(?:(?:can|could) you |please |make |build |generate |design |prepare |give me |create |write |a |an |the )+/i,
      '',
    )
    .replace(/^(?:spreadsheet|document|web page|presentation|deck|sheet|report|slides) (?:for|on|of|about) /i, '')
    .replace(/[.,!?]$/, '')
  const title = plainText(first || clean || kind)
  return short(title.charAt(0).toUpperCase() + title.slice(1), 70)
}
export async function exportFile(item: Artifact, body: string, format?: string) {
  const ext = format || extension[item.kind]
  let content: Buffer
  if (ext === extension[item.kind])
    content = Buffer.from(ext === 'csv' ? toCsv(valuesOnly(csvRows(body)), true) : body)
  else if (ext === 'pdf' && (item.kind === 'document' || item.kind === 'whiteboard' || item.kind === 'slides')) {
    const { exportPdf } = await import('./files/pdf-export.ts')
    content = await exportPdf(item.kind, item.title, body)
  } else if (ext === 'docx' && ['document', 'whiteboard'].includes(item.kind)) {
    const { word } = await import('./files/word.ts')
    content = await word(item.title, body)
  } else if (ext === 'xlsx' && (item.kind === 'sheet' || item.kind === 'data')) {
    const { excel } = await import('./files/excel.ts')
    content = await excel(item.title, csvRows(body))
  } else if (ext === 'pptx' && item.kind === 'slides') {
    const { slides } = await import('./files/slides.ts')
    content = await slides(item.title, body)
  } else throw new AppError('That export format is not supported for this item.')
  return { type: mime[ext] || 'application/octet-stream', name: safeTitle(item.title) + '.' + ext, content }
}
