import { readFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { chromium, type Browser } from 'playwright'
import { browserEnvironment } from '../browser/page.ts'
import { AppError } from '../store.ts'
import { check, MAX_FILE } from './limits.ts'
import { maxPages, withPdf } from './pdf.ts'
import { arrangePages } from './pdf-layout.ts'

type Printable = 'document' | 'whiteboard' | 'slides'
const large = 'The PDF exceeds 120 pages or 15 MB. Split it into smaller files.'
const failed = 'Couldn’t lay out this PDF. Try a smaller file or download the editable version.'
const unavailable =
  'PDF export needs sandboxed Chromium. Install it with “npx playwright install --only-shell chromium”.'
const pageRules = {
  document:
    "size:A4; margin:19mm 20mm 22mm; @bottom-right { content: counter(page) ' / ' counter(pages); font: 8.5pt Arial, sans-serif; color:#53655e }",
  whiteboard: 'size:A4 landscape; margin:0',
  slides: 'size:1280px 720px; margin:0',
}
const virtualPage = 'https://opendawn-print.invalid/'
const policy =
  "sandbox; default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
let styles = ''
function printStyles() {
  if (styles) return styles
  // Use the same bundled faces as the editor, including Greek, Cyrillic
  // and extended Latin subsets. Only read files in the font packages.
  const fonts = ['inter', 'source-serif-4'].map((name) => {
    const url = new URL(import.meta.resolve('@fontsource-variable/' + name + '/index.css'))
    return readFileSync(url, 'utf8').replace(
      /url\(\.\/files\/([\w.-]+\.woff2)\)/g,
      (_, file: string) =>
        'url(data:font/woff2;base64,' + readFileSync(new URL('files/' + file, url)).toString('base64') + ')',
    )
  })
  styles = fonts.join('\n') + '\n' + readFileSync(new URL('./pdf-print.css', import.meta.url), 'utf8')
  return styles
}

// Bound Markdown lexing independently of the HTTP loop.
async function source(kind: Printable, title: string, body: string) {
  const worker = new Worker(new URL('./pdf-source.ts', import.meta.url), {
    workerData: { kind, title, body },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 160, maxYoungGenerationSizeMb: 16 },
  })
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new AppError(failed))
      const timer = setTimeout(fail, 6500)
      worker.once('exit', () => {
        clearTimeout(timer)
        fail()
      })
      worker.once('error', fail)
      worker.once('message', ({ html, error }: { html?: string; error?: string }) => {
        clearTimeout(timer)
        if (html) resolve(html)
        else reject(new AppError(error || failed))
      })
    })
  } finally {
    await worker.terminate()
  }
}

async function render(browser: Browser, kind: Printable, title: string, content: string) {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    offline: true,
    acceptDownloads: false,
    permissions: [],
    serviceWorkers: 'block',
    viewport:
      kind === 'slides'
        ? { width: 1280, height: 720 }
        : kind === 'whiteboard'
          ? { width: 1122, height: 793 }
          : { width: 794, height: 1123 },
  })
  const page = await context.newPage()
  const label = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  // Encode every title character as a CSS escape. Margin boxes keep the
  // running footer outside the document area, even across long tables.
  const name = Array.from(title)
  const footer = (name.length > 42 ? [...name.slice(0, 41), '…'] : name)
    .map((ch) => '\\' + ch.codePointAt(0)!.toString(16) + ' ')
    .join('')
  const left =
    kind === 'document' ? '@bottom-left {content:"' + footer + '";font:8.5pt Arial,sans-serif;color:#53655e}' : ''
  const html =
    '<!doctype html><html><head><meta charset="utf-8"><title>' +
    label +
    '</title><style>' +
    printStyles() +
    '\n@page{' +
    pageRules[kind] +
    left +
    '}</style></head><body class="' +
    kind +
    '">' +
    content +
    '</body></html>'
  let loaded = false
  await context.route('**/*', async (route) => {
    const req = route.request()
    if (!loaded && req.isNavigationRequest() && req.frame() === page.mainFrame() && req.url() === virtualPage) {
      loaded = true
      await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: html,
        headers: {
          'Content-Security-Policy': policy,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        },
      })
    } else await route.abort('blockedbyclient')
  })
  await page.emulateMedia({ media: 'print' })
  await page.goto(virtualPage, { waitUntil: 'load', timeout: 6500 })
  check(loaded, failed)
  const count = await page.evaluate(arrangePages, maxPages)
  check(count !== -2, 'The title or headings are too long to fit. Shorten them before exporting a PDF.')
  check(count >= 0, large)
  const bytes = await page.pdf({
    printBackground: true,
    preferCSSPageSize: true,
    tagged: true,
    outline: true,
    pageRanges: '1-' + (maxPages + 1),
  })
  check(bytes.length <= MAX_FILE, large)
  const pages = await withPdf(bytes, async (pdf) => pdf.numPages)
  check(pages <= maxPages, large)
  check(pages > 0 && (!count || pages === count), failed)
  return bytes
}

let active = false
const queue: (() => void)[] = []
export async function exportPdf(kind: Printable, title: string, body: string) {
  check(
    body.length <= 300_000 && title.length <= 500,
    'PDF export supports up to 300,000 characters. Split this file into smaller parts.',
  )
  check(body.trim(), 'Add some text before exporting a PDF.')
  check(queue.length < 3, 'Other PDFs are still being prepared. Try again in a moment.')
  if (active) await new Promise<void>((resolve) => queue.push(resolve))
  else active = true
  let browser: Browser | undefined
  let timer: NodeJS.Timeout | undefined
  try {
    const content = await source(kind, title, body)
    // No browsing proxy or persistent profile. These launch options also
    // block DNS and loopback access before the request interceptor runs.
    browser = await chromium
      .launch({
        headless: true,
        chromiumSandbox: true,
        timeout: 10000,
        env: browserEnvironment(),
        proxy: { server: 'http://offline.invalid:80', bypass: '<-loopback>' },
        args: [
          '--host-resolver-rules=MAP * ~NOTFOUND',
          '--disable-background-networking',
          '--disable-sync',
          '--disable-quic',
          '--dns-prefetch-disable',
          '--js-flags=--max-old-space-size=128',
        ],
      })
      .catch(() => {
        throw new AppError(unavailable)
      })
    return await Promise.race([
      render(browser, kind, title, content),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AppError(failed)), 18000)
      }),
    ])
  } catch (error) {
    throw error instanceof AppError ? error : new AppError(failed)
  } finally {
    clearTimeout(timer)
    await browser?.close().catch(() => {})
    const next = queue.shift()
    if (next) next()
    else active = false
  }
}
