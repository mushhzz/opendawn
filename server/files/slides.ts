import { Lexer, type Token } from 'marked'
import PptxGenJS from 'pptxgenjs'
import { editableSlides } from '../../shared/formats.ts'
import { short } from '../store.ts'
import { check } from './limits.ts'

const maxSlides = 120
const large = 'The slide content would need more than 120 pages. Split the deck into smaller presentations.'
const wide = 75
const capacity = 11

function inline(tokens: Token[]): string {
  return tokens
    .map((token) => {
      if (token.type === 'br') return '\n'
      if (token.type === 'html' && /^<br\s*\/?>$/i.test(token.raw)) return '\n'
      if ('tokens' in token && token.tokens) return inline(token.tokens)
      return 'text' in token ? token.text : token.raw
    })
    .join('')
}

// Prefer paragraph boundaries. Only divide an individual paragraph if it
// could not fit on a slide by itself, including unbroken identifiers.
function split(source: string, limit: number) {
  const pieces: string[] = []
  let rest = source
  while (rest.length > limit) {
    let take = rest.lastIndexOf(' ', limit)
    if (take < limit / 2) take = limit
    if (/[\uD800-\uDBFF]/.test(rest[take - 1])) take--
    pieces.push(rest.slice(0, take))
    rest = rest.slice(take).trimStart()
    check(pieces.length <= maxSlides, large)
  }
  if (rest) pieces.push(rest)
  return pieces
}
interface Page {
  title: string
  body: string
  lines: number
  notes: string
}

function paginate(body: string) {
  const result: Page[] = []
  for (const source of editableSlides(body)) {
    const { body: text, notes } = source
    const [heading, ...overflow] = split(source.title, 148)
    let paragraph: string[] = [],
      lines = 0,
      continuation = false
    function flush() {
      check(result.length < maxSlides, large)
      result.push({
        title: heading + (continuation ? ' (continued)' : ''),
        body: paragraph.join('\n'),
        lines,
        notes: continuation ? '' : notes,
      })
      continuation = true
      paragraph = []
      lines = 0
    }
    for (const raw of [...overflow, text].join('\n').split(/\r?\n/)) {
      if (!raw.trim()) continue
      const clean = inline(
        Lexer.lexInline(
          raw
            .trim()
            .replace(/^[-*+]\s+/, '•  ')
            .replace(/^#{1,6}\s+/, ''),
        ),
      ).trim()
      if (!clean) continue
      const width = /[\u3000-\u9fff\uf900-\ufaff]/.test(clean) ? Math.floor(wide / 2) : wide
      for (const piece of split(clean, width * capacity)) {
        const units = Math.ceil(piece.length / width)
        if (lines && lines + units > capacity) flush()
        paragraph.push(piece)
        lines += units
      }
    }
    flush()
  }
  check(result.length, 'Add a title and slide content before exporting.')
  return result
}

export async function slides(title: string, body: string) {
  const pages = paginate(body)
  const deck = new PptxGenJS()
  deck.layout = 'LAYOUT_WIDE'
  deck.author = 'OpenDawn'
  deck.title = title
  for (const [index, page] of pages.entries()) {
    const cover = index === 0
    const slide = deck.addSlide()
    slide.background = { color: cover ? 'D7E7DF' : 'FAF9F5' }
    const label = short(title, 75).toUpperCase()
    if (!cover && label !== page.title.toUpperCase()) {
      slide.addText(label, {
        objectName: 'OpenDawn deck label',
        x: 0.82,
        y: 0.46,
        w: 11.6,
        h: 0.36,
        margin: 0,
        color: '346451',
        fontFace: 'Arial',
        fontSize: 11,
        bold: true,
        fit: 'shrink',
      })
    }
    const simpleCover = cover && page.lines <= 3
    const titleY = simpleCover ? 1.68 : 0.87
    const full = page.lines > 8
    slide.addText(page.title, {
      objectName: 'Slide title',
      x: 0.8,
      y: titleY,
      w: 11.76,
      h: 1.6,
      margin: 0,
      color: '1C3027',
      fontFace: 'Georgia',
      fontSize: page.title.length > 92 ? 29 : simpleCover ? 44 : 34,
      fit: 'shrink',
      valign: 'middle',
    })
    if (page.body)
      slide.addText(page.body, {
        objectName: 'Slide text',
        x: 0.84,
        y: titleY + 1.78,
        w: 11.56,
        h: simpleCover ? 2.5 : 3.92,
        margin: 0,
        color: '243C32',
        fontFace: 'Arial',
        fontSize: full ? 17 : simpleCover ? 23 : 21,
        paraSpaceAfter: full ? 4 : 9,
        fit: 'shrink',
        valign: 'top',
        wrap: true,
      })
    slide.addText(index + 1 + ' / ' + pages.length, {
      objectName: 'OpenDawn slide number',
      x: 10.7,
      y: 6.83,
      w: 1.8,
      h: 0.25,
      margin: 0,
      align: 'right',
      fontFace: 'Arial',
      fontSize: 11,
      color: '346451',
    })
    if (page.notes) slide.addNotes(page.notes)
  }
  return Buffer.from((await deck.write({ outputType: 'nodebuffer', compression: true })) as Uint8Array)
}
