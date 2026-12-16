import { check, type EditableContent, MAX_EDITABLE, TextBuffer, tooLong } from './limits.ts'
import { withPdf, maxPages, pageRaster } from './pdf.ts'
import { listText, literal } from './copy-office.ts'
import { maxScans, recognitionAvailable, recognizeInParent, unavailable, type Observation } from './recognize.ts'

type Line = { text: string; size: number; y: number; x: number }
type Page = import('pdfjs-dist/legacy/build/pdf.mjs').PDFPageProxy
type Recognize = (image: Uint8Array) => Promise<Observation[]>

const pageList = (pages: number[]) => (pages.length === 1 ? 'page ' : 'pages ') + pages.join(', ')

// A selectable page number can sit on top of a full-page scan. Leave
// sparse text-only pages and decorative thumbnails out of Vision.
async function looksScanned(page: Page, lines: Line[]) {
  if (lines.length > 5 || lines.reduce((n, line) => n + line.text.length, 0) > 100) return false
  const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const { fnArray, argsArray } = await page.getOperatorList()
  return fnArray.some((op, i) => {
    if (!lines.length && (op === OPS.constructPath || op === OPS.showText || op === OPS.rawFillPath)) return true
    if (
      op !== OPS.paintImageXObject &&
      op !== OPS.paintInlineImageXObject &&
      op !== OPS.paintImageMaskXObject &&
      op !== OPS.paintImageXObjectRepeat &&
      op !== OPS.paintInlineImageXObjectGroup
    )
      return false
    if (!lines.length) return true
    const args = argsArray[i]
    const width = Number(args[0]?.width ?? args[1]),
      height = Number(args[0]?.height ?? args[2])
    return width * height >= 65536
  })
}

// Vision boxes start at the bottom left of the rendered page. Keep native
// text where possible and merge the rest in visual reading order.
function mergeScan(page: Page, native: Line[], observations: Observation[]) {
  const view = page.getViewport({ scale: 1 })
  const originals = native.map((line) => {
    const [x, y] = view.convertToViewportPoint(line.x, line.y)
    return { ...line, x, y: view.height - y }
  })
  const extra: Line[] = []
  const key = (s: string) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, '')
  let uncertain = false
  for (const row of observations) {
    const text = row.text.replace(/\s+/g, ' ').trim()
    if (!text) continue
    const x = row.x * view.width,
      y = row.y * view.height,
      size = Math.max(1, row.height * view.height * 1.1)
    if (originals.some((line) => Math.abs(line.y - y) < Math.max(line.size, size) && key(line.text) === key(text)))
      continue
    extra.push({ text, x, y, size })
    if (row.confidence < 0.7) uncertain = true
  }
  const lines = originals
    .concat(extra)
    .sort((a, b) => (Math.abs(a.y - b.y) < Math.min(a.size, b.size) * 0.35 ? a.x - b.x : b.y - a.y))
  return { lines, addedChars: extra.reduce((total, line) => total + line.text.length, 0), uncertain }
}

/** PDF exposes positioned text runs. Preserve reading order and use the median
 * line size and vertical gaps as hints, without interpreting text as Markdown. */
export function copyPdf(
  bytes: Buffer,
  recognize: Recognize | null = recognitionAvailable() ? recognizeInParent : null,
): Promise<EditableContent> {
  return withPdf(bytes, async (doc) => {
    check(
      doc.numPages > 0 && doc.numPages <= maxPages,
      'Import a PDF with up to 120 pages. Split longer files before importing.',
    )
    const pages: Line[][] = [],
      scans: number[] = []
    let chars = 0,
      runs = 0
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      try {
        const content = await page.getTextContent()
        const lines: Line[] = []
        let line: Line | undefined,
          endX = 0
        const finish = () => {
          if (line?.text.trim()) {
            line.text = line.text.trim()
            lines.push(line)
          }
          line = undefined
        }
        for (const item of content.items) {
          if (!('str' in item)) continue
          chars += item.str.length
          check(chars <= MAX_EDITABLE, tooLong)
          check(
            ++runs <= 200000,
            'This PDF has too many text fragments. Split it into smaller files before importing.',
          )
          const x = Number(item.transform[4]),
            y = Number(item.transform[5])
          const size = Math.max(1, item.height || Math.abs(Number(item.transform[3])) || 10)
          if (line && Math.abs(line.y - y) > Math.max(size, line.size) * 0.55) finish()
          if (item.str) {
            if (!line) line = { text: '', size, y, x }
            if (line.text && x - endX > size * 0.15 && !/\s$/.test(line.text) && !/^\s/.test(item.str))
              line.text += ' '
            line.text += item.str
            line.size = Math.max(line.size, size)
            endX = x + item.width
          }
          if (item.hasEOL) finish()
        }
        finish()
        if (await looksScanned(page, lines)) scans.push(n)
        pages.push(lines)
      } finally {
        page.cleanup()
      }
    }
    const copied: number[] = [],
      uncertain: number[] = [],
      missed: number[] = []
    if (recognize) {
      check(
        scans.length <= maxScans,
        'This PDF needs text recognition on more than ' +
          maxScans +
          ' pages. Split it into smaller PDFs before importing.',
      )
      for (const n of scans) {
        const image = await pageRaster(doc, n, 'recognition')
        if (!image.visible) continue
        const result = mergeScan(await doc.getPage(n), pages[n - 1], await recognize(image.jpeg))
        if (!result.addedChars) {
          missed.push(n)
          continue
        }
        pages[n - 1] = result.lines
        chars += result.addedChars
        check(chars <= MAX_EDITABLE, tooLong)
        copied.push(n)
        if (result.uncertain) uncertain.push(n)
      }
    }
    const heights = pages.flatMap((lines) => lines.map((line) => line.size))
    check(
      heights.length,
      'This PDF has no selectable text. ' +
        (!recognize && scans.length
          ? unavailable
          : scans.length
            ? 'No readable text was recognized. Try a clearer scan or a searchable PDF.'
            : 'Choose a PDF with readable content.'),
    )
    heights.sort((a, b) => a - b)
    const base = heights[Math.floor((heights.length - 1) / 2)]
    const empty: number[] = [],
      out = new TextBuffer(MAX_EDITABLE)
    pages.forEach((lines, index) => {
      if (index) out.append('\n\n---\n\n')
      if (!lines.length) {
        empty.push(index + 1)
        out.append('_Page ' + (index + 1) + ' has no selectable text._')
      }
      let previousKind = ''
      lines.forEach(({ size, text, y }, i) => {
        const list = listText(text)
        const heading = !list && text.length <= 160 && size >= base * 1.18
        const kind = list ? 'list' : heading ? 'heading' : 'body'
        if (i) {
          const prior = lines[i - 1]
          const close = Math.abs(y - prior.y) <= Math.max(size, prior.size) * 1.5
          out.append(
            kind === 'list' && previousKind === 'list'
              ? '\n'
              : kind === 'body' && previousKind === 'body' && close
                ? '  \n'
                : '\n\n',
          )
        }
        out.append(list || (heading ? (size >= base * 1.55 ? '# ' : '## ') : '') + literal(text))
        previousKind = kind
      })
    })
    check(!out.full, tooLong)
    const notes = [
      'Headings and line breaks are estimated. Images, forms and page layout are omitted. Check tables and multi-column reading order.',
    ]
    if (copied.length)
      notes.unshift(
        'Apple Vision recognized text locally on ' +
          pageList(copied) +
          '. Check the text against the scan, especially names, dates and numbers.',
      )
    if (uncertain.length) notes.push('Some words may be inaccurate on ' + pageList(uncertain) + '.')
    if (missed.length)
      notes.push(
        'No additional text was recognized on ' + pageList(missed) + '. Only selectable text was copied there.',
      )
    if (!recognize && scans.length)
      notes.unshift('Scanned content on ' + pageList(scans) + ' was omitted. ' + unavailable)
    if (empty.length)
      notes.push(
        'Pages without selectable text are marked in the copy. Affected pages include ' +
          empty.slice(0, 10).join(', ') +
          (empty.length > 10 ? ' and ' + (empty.length - 10) + ' more.' : '.'),
      )
    return { kind: 'document', body: out.value, notes }
  })
}
