import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  HeadingLevel,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type INumberingOptions,
  type IParagraphOptions,
  type IRunOptions,
  type ParagraphChild,
} from 'docx'
import { marked, type Token, type Tokens } from 'marked'
import { check } from './limits.ts'

const ink = '202C28',
  green = '325C4D',
  muted = '536560'
const pageWidth = 11906,
  margin = 1280,
  contentWidth = pageWidth - 2 * margin
const tooLarge = 'This document is too complex for Word export. Split it into smaller sections.'
const headings = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
]
const codeStyle = { font: 'Consolas', size: 20, shading: { fill: 'EEF2F0' } }
const colors: Record<string, string> = {
  amp: '&',
  apos: "'",
  lt: '<',
  gt: '>',
  quot: '"',
  nbsp: '\u00a0',
  mdash: '—',
  ndash: '–',
}
function unescapeText(value: string) {
  return value.replace(/&(\w+|#\d{1,7}|#x[\da-f]{1,6});/gi, (raw, name: string) => {
    if (name[0] !== '#') return Object.hasOwn(colors, name) ? colors[name] : raw
    const n = Number(name.slice(1).replace(/^x/i, '0x'))
    return n >= 32 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : raw
  })
}

function rich(tokens: Token[], style: IRunOptions = {}, depth = 0): ParagraphChild[] {
  check(depth <= 40, tooLarge)
  const runs: ParagraphChild[] = []
  for (const token of tokens) {
    const next = (extra: IRunOptions) =>
      rich(('tokens' in token && token.tokens) || [], { ...style, ...extra }, depth + 1)
    switch (token.type) {
      case 'strong':
        runs.push(...next({ bold: true }))
        break
      case 'em':
        runs.push(...next({ italics: true }))
        break
      case 'del':
        runs.push(...next({ strike: true }))
        break
      case 'br':
        runs.push(new TextRun({ break: 1 }))
        break
      case 'codespan':
        runs.push(new TextRun({ ...style, ...codeStyle, color: ink, text: token.text }))
        break
      case 'image':
        runs.push(new TextRun({ ...style, italics: true, text: token.text || 'Image' }))
        break
      case 'link': {
        const link = URL.parse(token.href)
        if (
          link &&
          ['https:', 'http:'].includes(link.protocol) &&
          !link.username &&
          !link.password &&
          link.href.length <= 2048
        ) {
          const children = rich(
            token.tokens ?? [],
            { ...style, color: style.color || '195E87', underline: {} },
            depth + 1,
          )
          // Plain text and formatting only. Never fetch images or link targets.
          runs.push(
            new ExternalHyperlink({
              link: link.href,
              children: children.filter((part): part is TextRun => part instanceof TextRun),
            }),
          )
        } else runs.push(...next({}))
        break
      }
      case 'html':
        if (/^<br\s*\/?>$/i.test(token.raw)) runs.push(new TextRun({ break: 1 }))
        else runs.push(new TextRun({ ...style, text: token.raw }))
        break
      case 'text':
        if (token.tokens?.length) runs.push(...next({}))
        else runs.push(new TextRun({ ...style, text: unescapeText(token.text.replace(/\r?\n/g, ' ')) }))
        break
      case 'escape':
        runs.push(new TextRun({ ...style, text: token.text }))
        break
      case 'checkbox':
        runs.push(new TextRun({ ...style, text: token.checked ? '☑ ' : '☐ ' }))
        break
      default:
        runs.push(new TextRun({ ...style, text: token.raw }))
    }
  }
  return runs
}

function table(token: Tokens.Table) {
  const rows = [token.header, ...token.rows]
  const length = token.header.length
  check(length && length <= 48 && rows.length * length <= 10_000, tooLarge)
  const weights = token.header.map((_, i) =>
    Math.max(8, ...rows.slice(0, 200).map((row) => Math.min(36, row[i]?.text.length || 0))),
  )
  const total = weights.reduce((a, b) => a + b, 0)
  const widths = weights.map((w) => Math.floor((contentWidth * w) / total))
  const rule = { style: BorderStyle.SINGLE, color: 'D5DEDA', size: 4 }
  return new Table({
    width: { type: WidthType.DXA, size: contentWidth },
    columnWidths: widths,
    margins: { top: 85, bottom: 85, left: 100, right: 100 },
    borders: { top: rule, bottom: rule, left: rule, right: rule, insideHorizontal: rule, insideVertical: rule },
    rows: rows.map(
      (row, i) =>
        new TableRow({
          tableHeader: i === 0,
          children: row.map(
            (cell, j) =>
              new TableCell({
                width: { size: widths[j], type: WidthType.DXA },
                shading: { fill: i === 0 ? green : i % 2 ? 'FFFFFF' : 'F3F6F4' },
                children: [
                  new Paragraph({
                    alignment:
                      cell.align === 'center'
                        ? AlignmentType.CENTER
                        : cell.align === 'right'
                          ? AlignmentType.RIGHT
                          : AlignmentType.LEFT,
                    spacing: { before: 0, after: 0, line: 270 },
                    children: rich(cell.tokens, { bold: i === 0, color: i === 0 ? 'FFFFFF' : ink, size: 20 }),
                  }),
                ],
              }),
          ),
        }),
    ),
  })
}

function headingStyle(size: number, color = ink) {
  return {
    run: { font: 'Aptos Display', bold: true, size, color },
    paragraph: { keepNext: true, keepLines: true, spacing: { before: 245, after: 120 } },
  }
}

export async function word(title: string, body: string) {
  check(body.length <= 900_000 && body.split('\n').length <= 20_000, tooLarge)
  const children: (Paragraph | Table)[] = []
  const lists: INumberingOptions['config'][number][] = []
  const blocks = (tokens: Token[], level = 0, quoted = false, marker?: IParagraphOptions, depth = 0) => {
    check(depth <= 24, tooLarge)
    let checkbox = ''
    for (const token of tokens) {
      check(children.length < 10_000, tooLarge)
      if (token.type === 'space' || token.type === 'def') continue
      if (token.type === 'checkbox') {
        checkbox = token.checked ? '☑ ' : '☐ '
        continue
      }
      if (token.type === 'blockquote') {
        blocks(token.tokens ?? [], level, true, undefined, depth + 1)
        continue
      }
      if (token.type === 'list') {
        const list = token as Tokens.List
        const reference = 'opendawn-' + lists.length
        const current = Math.min(8, level)
        if (list.ordered) {
          check(lists.length < 1000, tooLarge)
          lists.push({
            reference,
            levels: Array.from({ length: current + 1 }, (_, i) => ({
              level: i,
              format: LevelFormat.DECIMAL,
              text: '%' + (i + 1) + '.',
              start: typeof list.start === 'number' ? list.start : 1,
              style: { paragraph: { indent: { left: 480 * (i + 1), hanging: 300 } } },
            })),
          })
        }
        for (const item of list.items) {
          const bullet: IParagraphOptions = item.task
            ? { indent: { left: 480 * (current + 1), hanging: 300 } }
            : list.ordered
              ? { numbering: { reference, level: current } }
              : { bullet: { level: current } }
          blocks(item.tokens, level + 1, quoted, bullet, depth + 1)
        }
        continue
      }
      if (token.type === 'table') {
        children.push(table(token as Tokens.Table))
        continue
      }
      const paragraph: IParagraphOptions = {
        ...(quoted
          ? {
              indent: { left: 260 },
              border: { left: { size: 14, color: '80A295', style: BorderStyle.SINGLE, space: 10 } },
            }
          : {}),
        ...(level ? { spacing: { after: 65, line: 290 } } : {}),
        ...marker,
      }
      marker = undefined
      const prefix = checkbox ? [new TextRun(checkbox)] : []
      checkbox = ''
      if (token.type === 'hr') {
        children.push(
          new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, color: 'C6D0CB', size: 6 } } }),
        )
      } else if (token.type === 'code') {
        const lines = (token as Tokens.Code).text.split('\n')
        children.push(
          new Paragraph({
            ...paragraph,
            shading: codeStyle.shading,
            indent: { left: 180, right: 180 },
            spacing: { before: 90, after: 150, line: 260 },
            children: lines.map((text, i) => new TextRun({ ...codeStyle, text, break: i ? 1 : 0 })),
          }),
        )
      } else {
        const heading = token.type === 'heading' ? headings[token.depth - 1] : undefined
        const inline =
          token.type === 'html'
            ? [new TextRun(token.raw.trim())]
            : rich(('tokens' in token && token.tokens) || [token], quoted ? { italics: true, color: muted } : {})
        children.push(new Paragraph({ ...paragraph, heading, children: [...prefix, ...inline] }))
      }
    }
  }
  blocks(marked.lexer(body, { gfm: true }))
  check(children.length, 'This document has no exportable content.')
  const doc = new Document({
    creator: 'OpenDawn',
    title,
    styles: {
      default: {
        document: {
          run: { font: 'Aptos', size: 22, color: ink },
          paragraph: { spacing: { after: 155, line: 300 } },
        },
        heading1: headingStyle(42),
        heading2: headingStyle(31, green),
        heading3: headingStyle(26),
        heading4: headingStyle(24, green),
        heading5: headingStyle(23),
        heading6: headingStyle(22, muted),
      },
    },
    numbering: { config: lists },
    sections: [
      {
        properties: {
          page: {
            size: { width: pageWidth, height: 16838 },
            margin: { top: 1250, left: margin, right: margin, bottom: 1250 },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [new TextRun({ children: [PageNumber.CURRENT], color: muted, size: 18 })],
              }),
            ],
          }),
        },
        children,
      },
    ],
  })
  return Packer.toBuffer(doc)
}
