import Papa from 'papaparse'
import type { ArtifactKind } from './app.ts'

export const extension = {
  document: 'md',
  sheet: 'csv',
  slides: 'md',
  data: 'csv',
  page: 'html',
  design: 'html',
  motion: 'html',
  whiteboard: 'md',
} as const

/** File types Make can copy into a local editable document, sheet or deck. */
export function canImport(name: string): boolean {
  return /[^./\\]\.(?:docx|pptx|xlsx|pdf|csv|tsv|txt|md|markdown)$/i.test(name.trim())
}

export function stripFence(value: string) {
  return value
    .trim()
    .replace(/^```(?:html|md|markdown|csv|text|json)?[ \t]*\r?\n([\s\S]*?)\n```\s*$/i, '$1')
    .trim()
}
export function plainText(value: string) {
  return value
    .replace(/<(?:style|script)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!?(\[.*?\])\([^)]*\)/g, '$1')
    .replace(/[*#_`\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
export function slideBlocks(text: string) {
  let parts = text
    .trim()
    .split(/\n\s*---+\s*\n/)
    .filter((x) => x.trim())
  if (parts.length < 2) parts = text.split(/\n(?=##? )/g).filter((x) => x.trim())
  return parts
}
export function slideParts(text: string) {
  return slideBlocks(text).map((s, i) => {
    const [title, ...rest] = s.trim().split('\n')
    return {
      title: plainText(title).replace(/^Slide\s+\d+[:.\s-]+/i, '') || `Slide ${i + 1}`,
      body: rest.join('\n').trim(),
    }
  })
}

/** Notes stay in the Markdown source for versioning, but never in audience-facing copy. */
export function separateNotes(body: string) {
  const start = body.lastIndexOf('<!--')
  if (start >= 0) {
    const comment = body.slice(start).trimEnd()
    const marker = comment.match(/^<!--\s*(?:speaker\s+)?notes?\s*:/i)
    if (marker && comment.endsWith('-->') && comment.indexOf('-->') === comment.length - 3) {
      const notes = comment
        .slice(marker[0].length, -3)
        .trim()
        .replaceAll('&#10;', '\n')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&')
      return { body: body.slice(0, start).trimEnd(), notes }
    }
  }
  return { body, notes: '' }
}

/** Keep pasted slide separators, headings and comment terminators inside the note. */
export function withSpeakerNotes(body: string, notes: string) {
  const value = notes
    .trim()
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/\r\n?|\n/g, '&#10;')
  if (!value) return body
  return (body.trimEnd() ? body.trimEnd() + '\n\n' : '') + '<!-- speaker notes: ' + value + ' -->'
}

export function editableSlides(text: string) {
  return slideParts(text).map(({ title, body }) => ({ title, ...separateNotes(body) }))
}

export function csvRows(csv: string) {
  const source = stripFence(csv)
  if (!source) return []
  // Blank physical rows can be referenced by formulas. Preserve their positions.
  const parsed = Papa.parse<string[]>(source, {
    skipEmptyLines: false,
    delimitersToGuess: [',', '\t', ';'],
    preview: 2001,
  })
  return parsed.data
}
export function toCsv(rows: string[][], safe = false) {
  const safeRows = safe
    ? rows.map((row) =>
        row.map((cell) =>
          /^(?:[\t\r\n]|\s*[=+@＝＋－＠-])/.test(cell) && !/^[-+]?\d+(?:\.\d+)?$/.test(cell) ? "'" + cell : cell,
        ),
      )
    : rows
  return Papa.unparse(safeRows, { newline: '\n', quotes: rows[0]?.length === 1 ? (value) => value === '' : false })
}
export function normalizeFile(body: string, kind: ArtifactKind) {
  const text = stripFence(body)
  if (kind === 'page' || kind === 'design' || kind === 'motion') {
    const html = text.match(/(?:<!doctype html[^>]*>\s*)?<html\b[\s\S]*?<\/html>/i)
    return html?.[0] || text
  }
  if (kind === 'sheet' || kind === 'data') {
    if (/^\s*\|/.test(text)) {
      const lines = text.split('\n').filter((l) => l.includes('|') && !/^\s*\|?[\s:|-]+\|?\s*$/.test(l))
      return toCsv(
        lines.map((line) =>
          line
            .trim()
            .replace(/^\||\|$/g, '')
            .split('|')
            .map((cell) => cell.trim()),
        ),
      )
    }
    return toCsv(csvRows(text))
  }
  return text
}
