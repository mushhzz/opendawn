import { plainText, slideParts, withSpeakerNotes } from '../../shared/formats.ts'
import { type Package, relationships, xml } from './archive.ts'
import { check, type EditableContent, MAX_EDITABLE, TextBuffer, tooLong } from './limits.ts'
import { numbering, slidePart, slidesInOrder } from './office.ts'

/** Text that wasn't written as Markdown must not turn into links, headings,
 * tables or slide boundaries just because it contains punctuation. */
export function literal(text: string) {
  return text
    .replace(/([\\\x60*_[\]<>|~])/g, '\\$1')
    .replace(/^([ \t]*)([#=+-])(?=\s|[#=+-]|$)/gm, '$1\\$2')
    .replace(/^([ \t]*\d{1,9})([.)])(?=\s)/gm, '$1\\$2')
}

function tableMarkdown(rows: string[][]) {
  const width = rows.reduce((n, row) => Math.max(n, row.length), 0)
  check(
    width && width <= 48 && width * rows.length <= 10000,
    'A table is too large to edit. Use a document with smaller tables.',
  )
  const lines = rows.map((row) => '| ' + Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ') + ' |')
  lines.splice(1, 0, '| ' + '--- | '.repeat(width).trimEnd())
  return lines.join('\n')
}

export function copyWord(files: Package): EditableContent {
  const out = new TextBuffer(MAX_EDITABLE)
  let previousList = false,
    paragraphs = 0,
    skipped = 0,
    tables = 0
  const block = (text: string, list = false) => {
    if (!text.trim()) return
    if (out.value) out.append(previousList && list ? '\n' : '\n\n')
    out.append(text)
    check(!out.full, tooLong)
    previousList = list
  }
  const marker = numbering(files)
  let style = '',
    list = '',
    depth = 0,
    heading = 0,
    paragraph = false,
    raw = '',
    formatted = '',
    run = ''
  let bold = false,
    italic = false,
    strike = false,
    code = false,
    inRun = false,
    inlineCode = false
  let table: string[][] | undefined,
    inCell = false,
    cell = '',
    row: string[] = []
  function flushRun() {
    if (!run) return
    raw += run
    check(raw.length <= MAX_EDITABLE, tooLong)
    const chars = (bold ? '**' : '') + (italic ? '*' : '')
    const marks = (strike ? '~~' : '') + chars,
      end = chars + (strike ? '~~' : '')
    const escaped = literal(run)
    if (inlineCode && !code && run.trim()) {
      let length = 1
      for (const ticks of run.matchAll(/\x60+/g)) length = Math.max(length, ticks[0].length + 1)
      const fence = '\x60'.repeat(length)
      formatted += fence + ' ' + run + ' ' + fence
    } else if (marks && run.trim()) {
      const first = escaped.length - escaped.trimStart().length
      const last = escaped.trimEnd().length
      formatted += escaped.slice(0, first) + marks + escaped.slice(first, last) + end + escaped.slice(last)
    } else formatted += escaped
    run = ''
  }
  function flushParagraph() {
    flushRun()
    const title = /^heading\s*([1-6])$/i.exec(style)
    let prefix = title
      ? '#'.repeat(Number(title[1])) + ' '
      : heading
        ? '#'.repeat(heading) + ' '
        : /^title$/i.test(style)
          ? '# '
          : /^subtitle$/i.test(style)
            ? '## '
            : ''
    let isList = false
    if (list && list !== '0') {
      prefix = marker(list, depth).replace('• ', '- ')
      isList = true
    } else if (/^ListBullet/i.test(style) || /^ListNumber/i.test(style)) {
      prefix = /number/i.test(style) ? '1. ' : '- '
      isList = true
    } else if (/^[☑☐]\s*/.test(raw)) {
      prefix = raw.startsWith('☑') ? '- [x] ' : '- [ ] '
      formatted = formatted.replace(/^[☑☐]\s*/, '')
      isList = true
    }
    if (inCell) {
      if (cell && formatted.trim()) cell += ' / '
      cell += formatted.trim().replace(/\s*\n\s*/g, ' / ')
      check(cell.length <= MAX_EDITABLE, tooLong)
    } else if (code || /^code/i.test(style)) {
      let length = 3
      for (const match of raw.matchAll(/^ *~+/gm)) length = Math.max(length, match[0].trim().length + 1)
      const fence = '~'.repeat(length)
      block(fence + '\n' + raw + '\n' + fence)
    } else if (formatted.trim()) block(prefix + formatted.trim().replace(/\n/g, '  \n'), isList)
    paragraph = false
  }
  xml(files.get('word/document.xml'), {
    open(tag, a) {
      if (skipped || ['del', 'moveFrom', 'drawing', 'pict', 'object'].includes(tag)) {
        skipped++
        return
      }
      if (tag === 'tbl') {
        check(!table, 'This document contains nested tables. Simplify them before importing an editable copy.')
        table = []
        tables++
      } else if (tag === 'tr') row = []
      else if (tag === 'tc') {
        inCell = true
        cell = ''
      } else if (tag === 'p') {
        check(
          !paragraph && ++paragraphs <= 20000,
          'This Word document contains too many or overlapping paragraphs. Split it into smaller sections.',
        )
        paragraph = true
        style = list = raw = formatted = run = ''
        depth = heading = 0
        code = bold = italic = strike = inlineCode = inRun = false
      } else if (paragraph) {
        const val = a['w:val'] || ''
        const enabled = !/^(?:0|false|off)$/i.test(val)
        if (tag === 'pStyle') style = val
        if (tag === 'outlineLvl' && /^[0-5]$/.test(val)) heading = Number(val) + 1
        if (tag === 'shd' && a['w:fill'] === 'EEF2F0') {
          if (inRun) inlineCode = true
          else code = true
        }
        if (tag === 'numId') list = val
        if (tag === 'ilvl') depth = Math.min(8, Math.max(0, Number.parseInt(val) || 0))
        if (tag === 'r') {
          flushRun()
          inRun = true
          bold = italic = strike = inlineCode = false
        }
        if (tag === 'b') bold = enabled
        if (tag === 'i') italic = enabled
        if (tag === 'strike') strike = enabled
        if (tag === 'tab') run += '\t'
        if (tag === 'br' || tag === 'cr') run += '\n'
        if (tag === 'noBreakHyphen') run += '‑'
      }
    },
    text(text, parent) {
      if (!skipped && paragraph && parent === 't') run += text
    },
    close(tag) {
      if (skipped) {
        skipped--
        return
      }
      if (tag === 'r' && paragraph) {
        flushRun()
        inRun = inlineCode = false
      } else if (tag === 'p') flushParagraph()
      else if (tag === 'tc') {
        row.push(cell)
        inCell = false
      } else if (tag === 'tr' && table) table.push(row)
      else if (tag === 'tbl' && table) {
        if (table.length) block(tableMarkdown(table))
        table = undefined
      }
    },
  })
  const notes = [
    'Word body text, headings and lists are copied. Page layout, images, headers, footers, comments and embedded objects are omitted.',
  ]
  if (tables)
    notes.push('The first row of each table becomes its header. Merged cells and table styling may differ.')
  return { kind: 'document', body: out.value, notes }
}

export function listText(line: string) {
  const match = /^(?:(?:[•◦▪●-])\s+|(\d{1,9})[.)]\s+)(.+)$/.exec(line)
  return match ? (match[1] ? match[1] + '. ' : '- ') + literal(match[2]) : ''
}

export function copyDeck(files: Package): EditableContent {
  const order = slidesInOrder(files, true)
  check(order.size && order.size <= 120, 'Choose a complete presentation with 1 to 120 slides.')
  const out = new TextBuffer(MAX_EDITABLE)
  let index = 0,
    empty = 0,
    speakers = 0
  for (const path of order) {
    index++
    const text = slidePart(files.get(path), true)
    const links = relationships(files, path, true)
    const notesPath = links
      ? [...links.values()].find((p) => p.startsWith('ppt/notesSlides/'))
      : path.replace('ppt/slides/slide', 'ppt/notesSlides/notesSlide')
    const notes = notesPath ? slidePart(files.get(notesPath), true) : ''
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    if (!lines.length) empty++
    const first = lines[0]
    const title =
      first &&
      first.length <= 240 &&
      !listText(first) &&
      plainText(first) === first &&
      !/^Slide\s+\d+[:.\s-]+/i.test(first)
        ? lines.shift()!
        : 'Slide ' + index
    if (out.value) out.append('\n\n---\n\n')
    out.append('# ' + title)
    let previousList = false
    for (const line of lines) {
      const list = listText(line)
      out.append((previousList && list ? '\n' : '\n\n') + (list || literal(line)))
      previousList = !!list
    }
    if (notes) {
      speakers++
      out.append('\n\n' + withSpeakerNotes('', notes))
    }
    check(!out.full, tooLong)
  }
  check(empty < order.size || speakers, 'This presentation has no editable text or speaker notes.')
  check(
    slideParts(out.value).length === order.size,
    'This presentation could not be converted without changing its slide count.',
  )
  const notes = [
    'Slide text follows presentation order. Images, animations, charts, master layouts and styling are omitted.',
  ]
  if (speakers) notes.push('Speaker notes are editable below each slide and included in PowerPoint exports.')
  if (empty) notes.push('Slides with no readable body text keep a numbered placeholder.')
  return { kind: 'slides', body: out.value, notes }
}
