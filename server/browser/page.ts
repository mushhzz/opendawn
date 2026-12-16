import { chromium, type Browser, type CDPSession, type LaunchOptions, type Page } from 'playwright'
import { z } from 'zod'
import {
  browserKeys,
  browserViewport,
  phoneViewport,
  normalizeBrowserUrl,
  type BrowserInput,
  type BrowserLink,
  type BrowserReading,
  type BrowserSource,
  type BrowserView,
} from '../../shared/browser.ts'
import { BrowserNetwork } from './network.ts'
import { LinkError, readDocument, researchAddress } from './link.ts'
import { GuidanceError, type SuggestedStep } from './guidance.ts'
import { ReviewedPage } from './reviewed-page.ts'

export class BrowserError extends Error {}

const coord = (extent: number) => z.number().int().min(0).lt(extent)
const point = { x: coord(browserViewport.width), y: coord(browserViewport.height) }
const distance = z.number().int().min(-2500).max(2500)
export const inputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('viewport'), phone: z.boolean() }),
  z.object({ kind: z.literal('navigate'), url: z.string().min(1).max(4096) }),
  z.object({ kind: z.enum(['back', 'forward', 'reload']) }),
  z.object({ kind: z.enum(['click', 'move']), ...point }),
  z.object({ kind: z.literal('drag'), ...point, toX: point.x, toY: point.y }),
  z.object({ kind: z.literal('scroll'), ...point, dx: distance, dy: distance }),
  z.object({ kind: z.literal('type'), text: z.string().min(1).max(4096) }),
  z.object({ kind: z.literal('key'), key: z.enum(browserKeys) }),
])

export function publicPageAddress(input: string): string {
  try {
    const url = new URL(normalizeBrowserUrl(input))
    url.search = ''
    url.hash = ''
    return url.href
  } catch {
    return ''
  }
}

// Fixed code, no page or model text is ever interpreted as JavaScript.
// Extract rendered text nodes directly. Never inspect form values or storage.
async function extract(page: Page, purpose: 'page' | 'links' | 'source' = 'page'): Promise<BrowserReading> {
  const raw = await page.evaluate((purpose) => {
    const skip =
      'script,style,noscript,template,input,select,option,textarea,[contenteditable],[role="textbox"],[hidden],[aria-hidden="true"]'
    const visible = (node: HTMLElement) =>
      !node.closest(skip) && node.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    const links: { text: string; url: string }[] = []
    const parts: string[] = []
    const body = document.body
    if (body) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      let parent: HTMLElement | null = null
      let length = 0
      for (let i = 0; i < 12000 && length < 14000; i++) {
        const node = walker.nextNode()
        if (!node) break
        const text = node.nodeValue?.slice(0, 14000).replace(/\s+/g, ' ').trim()
        const el = node.parentElement
        if (!text || !el || !visible(el)) continue
        const block = el.closest('p,li,section,article,div,h1,h2,h3,h4,h5,h6,tr') as HTMLElement | null
        parts.push(parent === block ? ' ' : '\n', text)
        parent = block
        length += text.length
      }
      for (let i = 0; purpose !== 'source' && i < 400 && links.length < (purpose === 'links' ? 200 : 40); i++) {
        const link = document.links[i]
        if (!link) break
        if (!(link instanceof HTMLAnchorElement) || !visible(link)) continue
        if (
          purpose === 'links' &&
          (link.hasAttribute('download') || !link.getClientRects().length || link.closest('form'))
        )
          continue
        const text = link.innerText.slice(0, 180).trim()
        if (text && link.href.length <= 4096 && !link.querySelector(skip)) links.push({ text, url: link.href })
      }
    }
    return {
      title: document.title.slice(0, 220),
      text: parts.join('').trim().slice(0, 14000),
      links,
    }
  }, purpose)
  const url = publicPageAddress(page.url())
  if (!url) throw new BrowserError('This page cannot be shared. Open a public website first.')
  const links = new Map<string, string>()
  for (const link of raw.links) {
    const href = purpose === 'links' ? researchAddress(link.url, link.text) : publicPageAddress(link.url)
    if (href && href !== url && !links.has(href)) links.set(href, link.text)
    if (links.size >= 40) break
  }
  return { url, title: raw.title, text: raw.text, links: Array.from(links, ([url, text]) => ({ url, text })) }
}

async function bounded<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  let stop: () => void
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([task, cancelled])
  } finally {
    signal.removeEventListener('abort', stop!)
  }
}

/** Use fresh profiles and identical sandbox requirements for every binary. */
async function launchChromium(options: LaunchOptions) {
  for (const channel of [undefined, 'chromium', 'chrome']) {
    try {
      return await chromium.launch({ ...options, channel, chromiumSandbox: true })
    } catch (reason) {
      if (reason instanceof Error && /executable doesn't exist|distribution .* is not found/i.test(reason.message))
        continue
      throw new BrowserError(
        'Could not start sandboxed Chromium. Check the local browser installation and OS sandbox support.',
      )
    }
  }
  throw new BrowserError('Install the local browser with “npx playwright install --only-shell chromium”.')
}

export function browserEnvironment() {
  // Keep the browser independent of credentials in the parent process.
  return Object.fromEntries(
    [
      'PATH',
      'HOME',
      'LANG',
      'TZ',
      'TMPDIR',
      'TMP',
      'TEMP',
      'SYSTEMROOT',
      'USERPROFILE',
      'LOCALAPPDATA',
      'XDG_RUNTIME_DIR',
      'LD_LIBRARY_PATH',
    ]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  )
}

type PageInteraction = Exclude<BrowserInput, { kind: 'navigate' | 'reload' | 'back' | 'forward' }>

export async function pageInteraction(page: Page, action: PageInteraction) {
  const viewport = page.viewportSize()
  if ('x' in action && (!viewport || action.x >= viewport.width || action.y >= viewport.height)) {
    throw new BrowserError('Wait for the browser to resize, then try again.')
  }
  switch (action.kind) {
    case 'viewport':
      await page.setViewportSize(action.phone ? phoneViewport : browserViewport)
      break
    case 'click':
      await page.mouse.click(action.x, action.y)
      break
    case 'move':
      await page.mouse.move(action.x, action.y)
      break
    case 'drag':
      if (!viewport || action.toX >= viewport.width || action.toY >= viewport.height)
        throw new BrowserError('Wait for the browser to resize, then try again.')
      await page.mouse.move(action.x, action.y)
      await page.mouse.down()
      try {
        await page.mouse.move(action.toX, action.toY, { steps: 10 })
      } finally {
        await page.mouse.up()
      }
      break
    case 'scroll':
      await page.mouse.move(action.x, action.y)
      await page.mouse.wheel(action.dx, action.dy)
      break
    case 'type':
      if (action.text.length === 1) await page.keyboard.type(action.text)
      else await page.keyboard.insertText(action.text)
      break
    case 'key':
      await page.keyboard.press(action.key)
      break
  }
}

function normalizeInput(raw: string) {
  try {
    return normalizeBrowserUrl(raw)
  } catch {
    throw new BrowserError('Enter a public website without credentials or a custom port.')
  }
}

/** One disposable Chromium process, one live tab and short-lived offline readers. */
export class IsolatedPage {
  #network = new BrowserNetwork()
  #browser?: Browser
  #page?: Page
  #cdp?: CDPSession
  #closed = false
  #requests = 0
  #capturing?: Promise<Partial<BrowserView>>
  #onExit: (why: string) => void
  #manual = false
  #revision = 0
  #enteredText = false
  #reviewed?: ReviewedPage

  get manual() {
    return this.#manual
  }
  set manual(value: boolean) {
    this.#manual = value
    // Never reuse an in-flight screenshot across the ownership boundary.
    this.#capturing = undefined
  }

  constructor(onExit: (why: string) => void) {
    this.#onExit = onExit
    this.#network.onLimit = () => onExit('This session reached the browser data limit.')
  }

  #ready() {
    if (this.#closed || !this.#page) throw new BrowserError('The browser session has ended.')
    return this.#page
  }

  async start(url: string) {
    const proxy = await this.#network.start()
    if (this.#closed) return
    this.#browser = await launchChromium({
      headless: true,
      proxy,
      env: browserEnvironment(),
      timeout: 15000,
      args: [
        '--disable-quic',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-extensions',
        '--disable-sync',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ],
    })
    if (this.#closed) {
      await this.#browser.close()
      return
    }
    this.#browser.on('disconnected', () => {
      if (!this.#closed) this.#onExit('The browser disconnected.')
    })
    const { page, cdp } = await this.#createTab()
    this.#page = page
    this.#cdp = cdp
    const response = await page.goto(url, { waitUntil: 'domcontentloaded' })
    if (!response) throw new BrowserError('This website did not return a page.')
    await this.#settle(page)
  }

  async #settle(page: Page) {
    // Hydrated sites often render their first useful text after DOMContentLoaded.
    await page.waitForLoadState('load', { timeout: 2200 }).catch(() => {})
    await page
      .waitForFunction(() => (document.body?.innerText.trim().length ?? 0) > 0, undefined, { timeout: 1200 })
      .catch(() => {})
  }

  async #createTab(reviewed?: ReviewedPage) {
    if (!this.#browser || this.#closed) throw new BrowserError('The browser session has ended.')
    const context = await this.#browser.newContext({
      viewport: this.#page?.viewportSize() || phoneViewport,
      offline: !!reviewed,
      deviceScaleFactor: 1,
      acceptDownloads: false,
      serviceWorkers: 'block',
      permissions: [],
      userAgent:
        'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' +
        this.#browser.version() +
        ' Safari/537.36 OpenDawn-Agent/1.0',
    })
    try {
      context.setDefaultNavigationTimeout(16000)
      context.setDefaultTimeout(4000)
      await context.routeWebSocket('**/*', (socket) => socket.close())
      await context.route('**/*', async (route) => {
        try {
          const request = route.request()
          normalizeBrowserUrl(request.url())
          if (++this.#requests > 2500) {
            this.#onExit('This session reached the browser request limit.')
            return
          }
          if (reviewed?.restricted) {
            await reviewed.route(route)
            return
          }
          if (
            (!this.manual && !['GET', 'HEAD'].includes(request.method())) ||
            request.resourceType() === 'media' ||
            (request.isNavigationRequest() && request.frame().page() !== this.#page)
          ) {
            await route.abort('blockedbyclient')
          } else {
            await route.continue()
          }
        } catch {
          await route.abort('blockedbyclient').catch(() => {})
        }
      })
      const page = await context.newPage()
      context.on('page', (next) => {
        if (next !== page) void next.close().catch(() => {})
      })
      page.on('framenavigated', (frame) => {
        if (this.#page === page && frame === page.mainFrame()) this.#revision++
      })
      page.on('crash', () => {
        if (this.#page === page) this.#onExit('The page stopped responding.')
      })
      page.on('close', () => {
        if (!this.#closed && this.#page === page) this.#onExit('The page was closed.')
      })
      page.on('dialog', (dialog) => {
        void dialog.dismiss().catch(() => {})
      })
      page.on('download', (file) => {
        void file.cancel().catch(() => {})
      })
      const cdp = await context.newCDPSession(page)
      // Prevent data channels from making independent direct network connections.
      await context.addInitScript(() => {
        for (const property of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport']) {
          Object.defineProperty(window, property, { value: undefined, configurable: false })
        }
      })
      return { page, cdp }
    } catch (reason) {
      await context.close().catch(() => {})
      throw reason
    }
  }

  async suggest(step: SuggestedStep, topic: string, ollama: boolean) {
    if (this.manual || this.#enteredText)
      throw new GuidanceError('Start a fresh public browser session to request suggestions after entering text.')
    const page = this.#ready(),
      revision = this.#revision
    const signal = AbortSignal.any([step.signal, AbortSignal.timeout(22_000)])
    const proposal = await bounded(step.suggest(page, revision, topic, ollama), signal)
    if (this.manual || this.#revision !== revision || this.#page !== page)
      throw new GuidanceError('The page changed. Ask again.')
    return proposal
  }

  async follow(step: SuggestedStep) {
    const previous = this.#ready(),
      revision = this.#revision
    const signal = AbortSignal.any([step.signal, AbortSignal.timeout(22_000)])
    const current = () => {
      signal.throwIfAborted()
      if (
        this.manual ||
        this.#enteredText ||
        this.#closed ||
        this.#page !== previous ||
        this.#revision !== revision
      )
        throw new GuidanceError('Browser control or the page changed. Ask again.')
    }
    current()
    const proposal = await bounded(step.approve(previous, revision), signal)
    current()
    const reviewed = new ReviewedPage(proposal.url, signal, this.#network.account)
    let replacement: Page | undefined
    try {
      await bounded(reviewed.load(), signal)
      current()
      const creating = this.#createTab(reviewed)
      const { page, cdp } = await bounded(creating, signal).catch((reason) => {
        void creating.then(({ page }) => page.context().close()).catch(() => {})
        throw reason
      })
      replacement = page
      const close = () =>
        void page
          .context()
          .close()
          .catch(() => {})
      signal.addEventListener('abort', close, { once: true })
      try {
        const response = await bounded(
          page.goto(proposal.url, { waitUntil: 'domcontentloaded', timeout: 9000 }),
          signal,
        )
        await bounded(this.#settle(page), signal)
        const hasText = await bounded(
          page.evaluate(() => !!document.body?.innerText.trim()),
          signal,
        )
        const title = (await bounded(page.title(), signal)).trim().slice(0, 220) || proposal.title
        current()
        if (!response || !reviewed.served || page.url() !== proposal.url || page.isClosed())
          throw new GuidanceError(
            'The page tried to move or could not be displayed. Your original tab is still open.',
          )
        if (!hasText)
          throw new GuidanceError(
            'No visible text appeared in the read-only view. Your original tab is still open.',
          )
        this.#page = page
        this.#cdp = cdp
        this.#reviewed = reviewed
        this.#revision++
        this.#capturing = undefined
        void previous
          .context()
          .close()
          .catch(() => {})
        return { url: proposal.url, title }
      } finally {
        signal.removeEventListener('abort', close)
      }
    } finally {
      reviewed.freeze()
      if (replacement && this.#page !== replacement)
        void replacement
          .context()
          .close()
          .catch(() => {})
    }
  }

  async extract(purpose: 'page' | 'links' = 'page'): Promise<BrowserReading> {
    if (this.manual) throw new BrowserError('You have control of this browser.')
    const page = this.#ready()
    const limit = AbortSignal.timeout(5000)
    try {
      return await bounded(extract(page, purpose), limit)
    } catch (error) {
      if (limit.aborted) throw new BrowserError('This page took too long to read.')
      throw error
    }
  }

  get location() {
    return this.#ready().url()
  }

  /** Never navigate the live tab during research. Load a single checked body
   * into a fresh offline renderer, with no scripts, secondary visits or cookies. */
  async readSource(item: BrowserLink, cancel: AbortSignal): Promise<BrowserSource> {
    cancel.throwIfAborted()
    if (!this.#browser || this.#closed || this.manual) throw new BrowserError('Browser control changed.')
    if (++this.#requests > 2500) {
      this.#onExit('This session reached the browser request limit.')
      throw new BrowserError('Request limit reached.')
    }
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(12000)])
    const document = await bounded(readDocument(item.url, signal, this.#network.account), signal)
    signal.throwIfAborted()
    const creating = this.#browser.newContext({
      viewport: browserViewport,
      javaScriptEnabled: false,
      offline: true,
      acceptDownloads: false,
      serviceWorkers: 'block',
      permissions: [],
    })
    const context = await bounded(creating, signal).catch((error) => {
      // Chromium may finish constructing the context after cancellation.
      void creating.then((late) => late.close()).catch(() => {})
      throw error
    })
    const close = () => void context.close().catch(() => {})
    signal.addEventListener('abort', close, { once: true })
    try {
      signal.throwIfAborted()
      let served = false
      await context.route('**/*', async (route) => {
        const request = route.request()
        if (served || request.url() !== item.url || !request.isNavigationRequest())
          return route.abort().catch(() => {})
        served = true
        await route
          .fulfill({
            ...document,
            status: 200,
            headers: {
              'Content-Security-Policy':
                "sandbox; default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
              'Referrer-Policy': 'no-referrer',
            },
          })
          .catch(() => {})
      })
      const page = await context.newPage()
      await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: 5000 })
      const reading = await bounded(extract(page, 'source'), signal)
      if (!served || page.url() !== item.url || !reading.text)
        throw new LinkError('No readable text was available without scripts.')
      return {
        title: (reading.title.trim() || item.title).slice(0, 200),
        url: item.url,
        text: reading.text.slice(0, 5000),
      }
    } finally {
      signal.removeEventListener('abort', close)
      await bounded(context.close(), AbortSignal.timeout(1500)).catch(() => {})
    }
  }

  async input(action: BrowserInput) {
    if (!this.manual) throw new BrowserError('Take control before interacting with this page.')
    const page = this.#ready()
    if (action.kind === 'type' || action.kind === 'key') this.#enteredText = true
    if (this.#reviewed && (action.kind === 'navigate' || action.kind === 'reload')) {
      if (action.kind === 'navigate') normalizeInput(action.url)
      // Only an explicit manual address or reload leaves the bounded offline view.
      await page.context().setOffline(false)
      this.#reviewed.restricted = false
      this.#reviewed = undefined
    }
    const wait = { waitUntil: 'domcontentloaded' as const }
    switch (action.kind) {
      case 'navigate':
        await page.goto(normalizeInput(action.url), wait)
        break
      case 'back':
        await page.goBack(wait)
        break
      case 'forward':
        await page.goForward(wait)
        break
      case 'reload':
        await page.reload(wait)
        break
      default:
        await pageInteraction(page, action)
    }
  }

  capture() {
    if (this.#capturing) return this.#capturing
    const frame = this.#capture().finally(() => {
      if (this.#capturing === frame) this.#capturing = undefined
    })
    this.#capturing = frame
    return frame
  }

  async #capture(): Promise<Partial<BrowserView>> {
    const page = this.#ready()
    const [frame, title, history] = await bounded(
      Promise.all([
        page.screenshot({ type: 'jpeg', quality: 80, timeout: 3000 }),
        page.title(),
        this.#cdp?.send('Page.getNavigationHistory'),
      ]),
      AbortSignal.timeout(4000),
    )
    return {
      phone: page.viewportSize()?.width === phoneViewport.width,
      ...(this.#reviewed ? { restricted: true } : {}),
      ...(this.#enteredText ? { suggestionBlocked: true } : {}),
      frame: frame.toString('base64'),
      title: title.slice(0, 220),
      url: page.url().slice(0, 4096),
      back:
        !!history && history.currentIndex > 0 && history.entries[history.currentIndex - 1]?.url !== 'about:blank',
      forward: !!history && history.currentIndex < history.entries.length - 1,
    }
  }

  async close() {
    if (this.#closed) return
    this.#closed = true
    this.#network.close()
    await this.#browser?.close().catch(() => {})
  }
}
