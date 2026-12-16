import type { Route } from 'playwright'
import { readDocument, readStaticFile } from './link.ts'

// A reviewed link replaces the tab only after successful rendering in a
// fresh, offline context. The browser never follows redirects or sends
// cookies. We fulfill just the reviewed document and bounded static files.
const headers = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src data:; object-src 'none'; form-action 'none'; base-uri 'none'; connect-src 'none'; frame-src 'none'; worker-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
}

export class ReviewedPage {
  #document?: Awaited<ReturnType<typeof readDocument>>
  #files = new Map<string, ReturnType<typeof readStaticFile>>()
  #bytes = 0
  #done = new AbortController()
  #account: (bytes: Buffer) => void
  #signal: AbortSignal
  #url: string
  restricted = true
  served = false
  constructor(url: string, signal: AbortSignal, account: (bytes: Buffer) => void) {
    this.#url = url
    this.#signal = AbortSignal.any([this.#done.signal, signal])
    this.#account = (bytes) => {
      account(bytes)
      this.#bytes += bytes.length
      if (this.#bytes > 8 * 1024 * 1024) {
        this.#done.abort()
        throw new Error('Rendering limit reached.')
      }
    }
  }
  async load() {
    this.#document = await readDocument(this.#url, this.#signal, this.#account)
  }
  freeze() {
    this.#done.abort()
    this.#files.clear()
    this.#document = undefined
  }
  async route(route: Route) {
    const request = route.request(),
      url = request.url()
    const kind = request.resourceType()
    if (this.#signal.aborted || request.method() !== 'GET') return route.abort()
    if (
      !this.served &&
      request.isNavigationRequest() &&
      !request.frame().parentFrame() &&
      url === this.#url &&
      this.#document
    ) {
      this.served = true
      return route.fulfill({ ...this.#document, status: 200, headers })
    }
    if (!this.served || request.isNavigationRequest() || (kind !== 'script' && kind !== 'stylesheet'))
      return route.abort()
    let file = this.#files.get(url)
    if (!file) {
      if (this.#files.size >= 16) return route.abort()
      const signal = AbortSignal.any([this.#signal, AbortSignal.timeout(4500)])
      file = readStaticFile(new URL(this.#url).origin, url, kind, signal, this.#account)
      this.#files.set(url, file)
    }
    const data = await file
    if (this.#signal.aborted) return route.abort()
    return route.fulfill({ ...data, status: 200, headers })
  }
}
