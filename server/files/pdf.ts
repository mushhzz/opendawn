import { fileURLToPath } from 'node:url'
import { AppError } from '../store.ts'
import { check, MAX_FILE, MAX_TEXT, TextBuffer, textWarning, type DocumentContent } from './limits.ts'
import { maxScanBytes } from './recognize.ts'

export const maxPages = 120
const previewPages = 3
const unreadable = 'Couldn’t read this PDF. Choose a complete, unencrypted PDF.'
type PdfDocument = import('pdfjs-dist/legacy/build/pdf.mjs').PDFDocumentProxy

// Use the canvas factory supplied by PDF.js. The optional native canvas
// dependency is only required for scanned pages, never for text extraction.
interface Canvas {
  canvas: HTMLCanvasElement & { toBuffer(type: 'image/jpeg', quality: number): Buffer }
  context: CanvasRenderingContext2D
}
interface Factory {
  create(width: number, height: number): Canvas
  destroy(value: Canvas): void
}
export async function pageRaster(doc: PdfDocument, index: number, mode: 'preview' | 'recognition') {
  const recognition = mode === 'recognition'
  const page = await doc.getPage(index)
  const factory = doc.canvasFactory as Factory
  let target: Canvas | undefined
  try {
    const { width, height } = page.getViewport({ scale: 1 })
    const side = Math.max(width, height)
    check(Number.isFinite(side) && Math.min(width, height) > 0 && side < 100_000, unreadable)
    const viewport = page.getViewport({ scale: recognition ? Math.min(5, 2200 / side) : Math.min(3, 1440 / side) })
    target = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height))
    await page.render({ canvas: target.canvas, viewport, background: '#fff' }).promise
    const pixels = target.context.getImageData(0, 0, target.canvas.width, target.canvas.height).data
    let visible = false
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] < 245 || pixels[i + 1] < 245 || pixels[i + 2] < 245) {
        visible = true
        break
      }
    }
    const jpeg = target.canvas.toBuffer('image/jpeg', recognition ? 91 : 82)
    check(
      jpeg.length > 0 && jpeg.length <= (recognition ? maxScanBytes : 1_200_000),
      recognition
        ? 'This scan is too dense. Try a smaller page.'
        : 'This scanned page is too large. Attach a smaller page image.',
    )
    return { jpeg: new Uint8Array(jpeg), visible }
  } finally {
    if (target) factory.destroy(target)
    page.cleanup()
  }
}

export async function withPdf<T>(bytes: Buffer, read: (doc: PdfDocument) => Promise<T>): Promise<T> {
  check(
    bytes.length > 8 &&
      bytes.length <= MAX_FILE &&
      bytes.subarray(0, 1024).includes('%PDF-') &&
      bytes.subarray(-2048).includes('%%EOF'),
    unreadable,
  )
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const resources = fileURLToPath(new URL('./', import.meta.resolve('pdfjs-dist/package.json')))
  const loading = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: false,
    disableFontFace: true,
    useWorkerFetch: false,
    cMapUrl: resources + 'cmaps/',
    standardFontDataUrl: resources + 'standard_fonts/',
    wasmUrl: resources + 'wasm/',
    isOffscreenCanvasSupported: false,
    stopAtErrors: true,
    verbosity: 0,
    maxImageSize: 24_000_000,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
  })
  try {
    return await read(await loading.promise)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError(unreadable)
  } finally {
    await loading.destroy()
  }
}

export async function inspectPdf(bytes: Buffer, allowPreviews = false): Promise<DocumentContent> {
  return withPdf(bytes, async (doc) => {
    const result = new TextBuffer()
    let processed = 0,
      empty = 0
    for (let index = 1; index <= Math.min(doc.numPages, maxPages) && !result.full; index++) {
      const page = await doc.getPage(index)
      try {
        const content = await page.getTextContent()
        if (!content.items.some((item) => 'str' in item && item.str.trim())) empty++
        let gap = false
        for (const item of content.items) {
          if (!('str' in item)) continue
          if (item.str) {
            if (gap && !/^\s/.test(item.str)) result.append(' ')
            result.append(item.str)
            gap = !/\s$/.test(item.str)
          }
          if (item.hasEOL) {
            result.append('\n')
            gap = false
          }
          if (result.full) break
        }
        if (!result.value.endsWith('\n')) result.append('\n')
        processed++
      } finally {
        page.cleanup()
      }
    }
    if (!allowPreviews || result.value.trim()) {
      const warning = result.full
        ? textWarning
        : processed < doc.numPages
          ? 'Only the first ' + processed + ' PDF pages were indexed.'
          : empty && result.value.trim()
            ? 'Some pages had no selectable text. Attach those pages as images for visual review.'
            : undefined
      return { text: result.value, warning }
    }
    const previews: Uint8Array[] = []
    let visible = false
    for (let i = 1; i <= Math.min(doc.numPages, previewPages); i++) {
      const page = await pageRaster(doc, i, 'preview')
      visible ||= page.visible
      previews.push(page.jpeg)
    }
    check(visible, 'No readable content in the PDF previews. Attach individual page images instead.')
    const scope =
      doc.numPages > previews.length
        ? 'Only the first ' + previews.length + ' of ' + doc.numPages + ' pages'
        : previews.length === 1
          ? 'One page'
          : 'All ' + previews.length + ' pages'
    return {
      text: '',
      previews,
      warning:
        'No selectable text. ' +
        scope +
        (previews.length === 1 ? ' is available as an image' : ' are available as images') +
        ' for local vision models only.',
    }
  })
}

// The connector already calls this inside its own parser worker. It indexes
// searchable text only and never renders or persists image previews.
export async function pdfText(bytes: Buffer) {
  return (await inspectPdf(bytes)).text.slice(0, MAX_TEXT)
}
