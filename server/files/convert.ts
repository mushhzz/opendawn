import Papa from 'papaparse'
import { numberCell } from '../../shared/cells.ts'
import { csvRows, toCsv } from '../../shared/formats.ts'
import { check, decodeText, type EditableContent, MAX_EDITABLE, tooLong } from './limits.ts'
import { openOffice } from './office.ts'
import { editableWorksheet } from './worksheet.ts'
import { literal, copyDeck, copyWord } from './copy-office.ts'
import { copyPdf } from './copy-pdf.ts'

const gridLimit = 'Use a table with up to 2,000 rows and 256 columns.'

function sheet(rows: string[][], notes: string[], sheets?: string[]): EditableContent {
  check(rows.length && rows.length <= 2000, gridLimit)
  const width = rows.reduce((n, row) => Math.max(n, row.length), 1)
  check(width <= 256, gridLimit)
  let escaped = false
  const grid = Array.from({ length: rows.length }, (_, r) =>
    Array.from({ length: width }, (_, c) => {
      const text = rows[r]?.[c] ?? ''
      if (/^(?:[\t\r\n]|\s*[=+@＝＋－＠-])/.test(text) && numberCell(text) === null) {
        escaped = true
        return "'" + text
      }
      return text
    }),
  )
  if (escaped) notes.push('Formula-like text is prefixed with an apostrophe to keep it inactive.')
  const saved = (body: string) => {
    check(body.length <= MAX_EDITABLE, tooLong)
    const roundTrip = csvRows(body)
    return (
      roundTrip.length === grid.length &&
      grid.every((row, r) => roundTrip[r]?.length === width && row.every((value, c) => roundTrip[r][c] === value))
    )
  }
  let body = toCsv(grid)
  // A one-column sheet can contain tabs or semicolons in every cell. Quote
  // everything if the editor's delimiter detection would split a literal value.
  if (!saved(body)) {
    body = Papa.unparse(grid, { newline: '\n', quotes: true })
    check(
      saved(body),
      'This table could not be converted without changing cells. Export it as standard CSV and try again.',
    )
  }
  return { kind: 'sheet', body, notes, ...(sheets ? { sheets } : {}) }
}

function delimited(text: string, tsv: boolean) {
  const source = text.replace(/\n$/, '')
  const parsed = Papa.parse<string[]>(source, {
    delimiter: tsv ? '\t' : '',
    delimitersToGuess: [',', ';'],
    skipEmptyLines: false,
    preview: 2001,
  })
  check(!parsed.meta.truncated && parsed.data.length <= 2000, gridLimit)
  check(
    parsed.errors.every((error) => error.code === 'UndetectableDelimiter'),
    'Some values have invalid or incomplete quotes. Save the complete table as CSV or TSV and try again.',
  )
  const notes = ['The first row is displayed as column headings. All rows remain editable.']
  if (parsed.data.some((row) => row.length !== parsed.data[0]?.length))
    notes.push('Short rows are padded with blank cells.')
  return sheet(parsed.data, notes)
}

function markdown(text: string) {
  let fence = ''
  let escaped = false
  const body = text
    .split('\n')
    .map((line) => {
      const delimiter = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line)
      if (fence) {
        if (delimiter && delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = ''
        return line
      }
      if (delimiter) {
        fence = delimiter[1]
        return line
      }
      // Keep literal HTML out of the rich editor's HTML parsing path. Markdown
      // links, autolinks, fenced examples and inline code keep their source.
      return line.replace(/\x60+[^ \x60][^\x60]*\x60+|<(?=\/?[A-Za-z][\w.:-]*(?:\s|\/?>)|[!?])/g, (match) => {
        if (match !== '<') return match
        escaped = true
        return '&lt;'
      })
    })
    .join('\n')
  const notes = ['Markdown formatting is retained. Embedded images may appear as alternate text.']
  if (escaped) notes.push('Raw HTML is displayed as text.')
  return { kind: 'document' as const, body, notes }
}

async function content(kind: string, bytes: Buffer, index: number): Promise<EditableContent> {
  if (kind === 'pdf') return copyPdf(bytes)
  if (['docx', 'pptx', 'xlsx'].includes(kind)) {
    const { files } = openOffice(bytes, kind)
    if (kind === 'docx') return copyWord(files)
    if (kind === 'pptx') return copyDeck(files)
    const { rows, sheets, notes } = editableWorksheet(files, index)
    return sheet(rows, notes, sheets)
  }
  const text = decodeText(bytes).replace(/\r\n?/g, '\n')
  check(text.trim(), 'This file has no readable content.')
  check(text.length <= MAX_EDITABLE, tooLong)
  if (kind === 'csv' || kind === 'tsv') return delimited(text, kind === 'tsv')
  if (kind === 'md' || kind === 'markdown') return markdown(text)
  check(kind === 'txt', 'Choose a supported file type.')
  const body = text
    .split('\n')
    .map((line) => literal(line))
    .join('\n')
    .replace(/([^\n])\n(?=[^\n])/g, '$1  \n')
  return {
    kind: 'document',
    body,
    notes: ['Plain text is copied with line breaks. Markdown punctuation is kept literal.'],
  }
}

/** Only called inside the bounded document worker. */
export async function convert(kind: string, bytes: Buffer, index: number) {
  const copy = await content(kind, bytes, index)
  check(copy.body.trim(), 'No editable text was found in this file.')
  check(copy.body.length <= MAX_EDITABLE, tooLong)
  return copy
}
