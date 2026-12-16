import { createHash, randomUUID } from 'node:crypto'
import { Router } from 'express'
import { chromium, type Browser, type Page } from 'playwright'
import { z } from 'zod'
import { browserViewport, phoneViewport } from '../shared/browser.ts'
import { browserEnvironment, inputSchema, pageInteraction } from './browser/page.ts'

// This document is fulfilled from memory, never served by the application's origin.
// Its CSP applies to the entire response, including markup before the first <head>.
const virtualPage = 'https://opendawn-preview.invalid/'
const policy = [
  'sandbox allow-scripts',
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "connect-src 'none'",
].join('; ')

const launch = z
  .object({
    html: z.string().min(1).max(900_000),
    phone: z.boolean(),
    reducedMotion: z.boolean(),
  })
  .strict()
const controls = z
  .array(
    inputSchema.refine((a) => ['click', 'move', 'drag', 'scroll', 'type', 'key', 'viewport'].includes(a.kind)),
  )
  .max(48)

class Preview {
  readonly id = randomUUID()
  readonly dispose: () => void
  private browser?: Browser
  private page?: Page
  private stopped = false
  private failed = false
  private previous?: string
  private idle?: NodeJS.Timeout
  private deadline: NodeJS.Timeout
  busy = true

  constructor(dispose: () => void) {
    this.dispose = dispose
    this.deadline = setTimeout(dispose, 15 * 60_000).unref()
    this.touch()
  }
  touch() {
    clearTimeout(this.idle)
    this.idle = setTimeout(this.dispose, 30_000).unref()
  }
  async close() {
    if (this.stopped) return
    this.stopped = true
    clearTimeout(this.idle)
    clearTimeout(this.deadline)
    await this.browser?.close().catch(() => {})
  }

  async start(options: z.infer<typeof launch>) {
    this.browser = await chromium.launch({
      chromiumSandbox: true,
      headless: true,
      timeout: 12_000,
      env: browserEnvironment(),
      // Never attach the browsing proxy, which permits public websites. The
      // fixed invalid proxy and resolver rule also cover loopback connections.
      proxy: { server: 'http://offline.invalid:80', bypass: '<-loopback>' },
      args: [
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-quic',
        '--dns-prefetch-disable',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--js-flags=--max-old-space-size=96',
      ],
    })
    if (this.stopped) {
      await this.browser.close()
      throw new Error('Preview closed.')
    }
    this.browser.on('disconnected', this.dispose)
    const context = await this.browser.newContext({
      viewport: options.phone ? phoneViewport : browserViewport,
      reducedMotion: options.reducedMotion ? 'reduce' : 'no-preference',
      offline: true,
      permissions: [],
      acceptDownloads: false,
      serviceWorkers: 'block',
    })
    context.setDefaultTimeout(2500)
    const page = (this.page = await context.newPage())
    context.on('page', (next) => {
      if (next !== page) void next.close().catch(() => {})
    })
    page.on('crash', this.dispose)
    page.on('close', this.dispose)
    page.on('pageerror', () => {
      this.failed = true
    })
    page.on('dialog', (dialog) => void dialog.dismiss().catch(() => {}))
    page.on('download', (file) => void file.cancel().catch(() => {}))
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame() || frame.url().split('#')[0] !== virtualPage) this.dispose()
    })
    // No recording, peer-to-peer channels, online speech or worker surfaces.
    // This supplements CSP, offline mode, request interception and the proxy.
    await context.routeWebSocket('**/*', (socket) => socket.close())
    await context.addInitScript(() => {
      for (const name of [
        'RTCPeerConnection',
        'webkitRTCPeerConnection',
        'WebTransport',
        'WebSocket',
        'SpeechRecognition',
        'webkitSpeechRecognition',
        'speechSynthesis',
        'PaymentRequest',
        'Notification',
        'Worker',
        'SharedWorker',
        'BroadcastChannel',
        'EventSource',
      ]) {
        try {
          Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false })
        } catch {}
      }
    })
    let served = false
    await context.route('**/*', async (route) => {
      const req = route.request()
      if (!served && req.isNavigationRequest() && req.url() === virtualPage && req.frame() === page.mainFrame()) {
        served = true
        await route
          .fulfill({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            headers: {
              'Content-Security-Policy': policy,
              'Permissions-Policy':
                'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), payment=()',
              'Referrer-Policy': 'no-referrer',
              'Cache-Control': 'no-store',
            },
            body: options.html,
          })
          .catch(() => {})
      } else await route.abort('blockedbyclient').catch(() => {})
    })
    await page.goto(virtualPage, { waitUntil: 'domcontentloaded', timeout: 4500 })
    if (!served || this.stopped) throw new Error('Preview failed.')
    return this.update([])
  }

  async update(actions: z.infer<typeof controls>) {
    const page = this.page
    if (!page || this.stopped) throw new Error('Preview closed.')
    for (const action of actions) {
      // Navigation operations are excluded from this endpoint, even though
      // some other browser controls share its coordinate and key validators.
      switch (action.kind) {
        case 'move':
        case 'drag':
        case 'click':
        case 'key':
        case 'type':
        case 'viewport':
        case 'scroll':
          await pageInteraction(page, action)
          break
      }
    }
    const frame = await page.screenshot({ type: 'jpeg', quality: 87, timeout: 2300 })
    if (this.stopped) throw new Error('Preview closed.')
    this.touch()
    const hash = createHash('sha256').update(frame).digest('hex')
    const changed = hash !== this.previous
    this.previous = hash
    return { id: this.id, frame: changed ? frame.toString('base64') : undefined, scriptError: this.failed }
  }
}

/** One isolated session at a time. No model-facing API or application state. */
export class LocalPreview {
  readonly router = Router()
  #session?: Preview

  constructor() {
    this.router.use((req, res, next) => {
      res.set('Cache-Control', 'no-store')
      if (req.method !== 'POST' || req.get('X-OpenDawn') !== '1' || !req.is('application/json')) {
        res.status(403).json({ error: 'Use the local preview controls.' })
        return
      }
      next()
    })

    this.router.post('/start', async (req, res) => {
      const input = launch.safeParse(req.body)
      if (!input.success) {
        res.status(400).json({ error: 'Choose a page with up to 900,000 characters.' })
        return
      }
      if (this.#session) {
        res.status(409).json({ error: 'A preview is already running. Stop it before starting another.' })
        return
      }
      const current = new Preview(() => {
        void this.#end(current)
      })
      this.#session = current
      res.once('close', () => {
        if (!res.writableFinished) void this.#end(current)
      })
      try {
        const result = await current.start(input.data)
        current.busy = false
        res.json(result)
      } catch {
        await this.#end(current)
        res
          .status(400)
          .json({ error: 'Couldn’t run the page. Check the script and the local Chromium installation.' })
      }
    })

    this.router.post(['/frame', '/close'], async (req, res) => {
      const current = this.#session
      if (!current || current.id !== req.body?.id) {
        res.status(409).json({ error: 'The preview ended. Run the page again to continue.' })
        return
      }
      if (req.path === '/close') {
        await this.#end(current)
        res.json({ ok: true })
        return
      }
      const input = controls.safeParse(req.body.actions)
      if (!input.success || current.busy) {
        res.status(400).json({ error: 'Invalid or overlapping preview input.' })
        return
      }
      current.busy = true
      const limit = setTimeout(current.dispose, 5000).unref()
      try {
        res.json(await current.update(input.data))
      } catch {
        await this.#end(current)
        res.status(400).json({ error: 'The preview stopped responding. Check the page and run it again.' })
      } finally {
        current.busy = false
        clearTimeout(limit)
      }
    })
  }

  async #end(session: Preview) {
    if (this.#session !== session) return
    this.#session = undefined
    await session.close()
  }

  async close() {
    if (this.#session) await this.#end(this.#session)
  }
}
