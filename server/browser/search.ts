import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import { setTimeout as pause } from 'node:timers/promises'
import { Router } from 'express'
import { z } from 'zod'
import {
  validSearchQuery,
  webSearchProviders,
  webSearchResultLimit,
  type WebSearchProvider,
  type WebSearchResponse,
  type WebSearchResult,
} from '../../shared/web-search.ts'
import { comparisonUrl, researchAddress } from '../../shared/browser.ts'
import { publicDestination } from './network.ts'
import { SearchReadings } from './search-review.ts'

const input = z.strictObject({
  provider: z.enum(webSearchProviders),
  query: z.string().refine(validSearchQuery).trim(),
})
const responseLimit = 1024 * 1024
const maxWait = 10_000
const agent = 'OpenDawn/1.0 (user-initiated reference search)'

class SearchError extends Error {
  status: number
  retry: number
  constructor(message: string, status = 502, retry = 0) {
    super(message)
    this.status = status
    this.retry = retry
  }
}

// Provider text is for display only. Neither snippets nor titles become HTML.
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
function plain(value: unknown, max = 280) {
  if (typeof value !== 'string') return ''
  const text = value
    .slice(0, 3000)
    .replace(/<[^<>]{1,500}>/g, '')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (_, name: string) => {
      if (!name.startsWith('#')) return entities[name.toLowerCase()]
      const code = Number(name.slice(1).replace(/^x/i, '0x'))
      return code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : ''
    })
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length <= max
    ? text
    : text
        .slice(0, max - 1)
        .toWellFormed()
        .trimEnd() + '…'
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}
function first(list: unknown): unknown {
  return Array.isArray(list) ? list[0] : undefined
}

// Build article and DOI addresses from identifiers. Ignore arbitrary redirect
// URLs and thumbnails that may appear in API responses.
function identifier(value: unknown) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 320 ||
    !value.isWellFormed() ||
    /[\\\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value)
  )
    return ''
  const parts = value.split('/')
  if (parts.some((s) => !s || s === '.' || s === '..')) return ''
  return parts.map(encodeURIComponent).join('/')
}

function result(provider: WebSearchProvider, item: Record<string, unknown>): WebSearchResult | undefined {
  if (provider === 'crossref') {
    const title = plain(first(item.title), 180)
    const doi = identifier(item.DOI)
    if (!title || !/^10\.\d{4,9}\/./.test(doi)) return
    const journal = plain(first(item['container-title']), 105)
    const publisher = plain(item.publisher, 90)
    const year = first(first(record(item.issued)['date-parts']))
    const details = [journal, publisher, Number.isInteger(year) ? String(year) : ''].filter(Boolean)
    return { title, url: 'https://doi.org/' + doi, snippet: [...new Set(details)].join(' · ') }
  }
  const title = plain(item.title, 180)
  if (!title) return
  if (provider === 'wikipedia') {
    const key = identifier(item.key)
    if (!key || /^(?:special|talk|media|file|user|wikipedia|template|help|category|portal)%3a/i.test(key)) return
    return {
      title,
      url: 'https://en.wikipedia.org/wiki/' + key,
      snippet: plain(item.excerpt) || plain(item.description),
    }
  }
  if (typeof item.url !== 'string') return
  const url = researchAddress(item.url, title)
  if (url) return { title, url, snippet: plain(item.content) }
}

function resultsFor(provider: WebSearchProvider, data: unknown): WebSearchResponse {
  const body = record(data)
  const list =
    provider === 'wikipedia' ? body.pages : provider === 'crossref' ? record(body.message).items : body.results
  if (!Array.isArray(list)) throw new SearchError('The search provider returned an unreadable response.')
  const results: WebSearchResult[] = []
  for (const entry of list.slice(0, 50)) {
    const next = result(provider, record(entry))
    if (!next || results.some((existing) => existing.url === next.url)) continue
    results.push(next)
    if (results.length === webSearchResultLimit) break
  }
  return { results }
}

function searxngPort(appPort: number | undefined) {
  // An operator can opt into one loopback service. The client cannot specify
  // a host, path, port, API key, or additional request parameters.
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/?$/.exec(process.env.OPENDAWN_SEARXNG_URL || '')
  const port = Number(match?.[1])
  if (!(port >= 1024 && port <= 65535) || port === appPort) {
    throw new SearchError(
      'Set OPENDAWN_SEARXNG_URL to a local SearXNG service, such as http://127.0.0.1:8080, and enable JSON search.',
      409,
    )
  }
  return port
}

async function requestSearch(
  provider: WebSearchProvider,
  query: string,
  appPort: number | undefined,
  signal: AbortSignal,
) {
  if (provider === 'wikidata') return findSite(query, signal)
  const local = provider === 'searxng'
  const limit = String(webSearchResultLimit)
  const path = local
    ? '/search'
    : provider === 'wikipedia'
      ? '/w/rest.php/v1/search/page?' + new URLSearchParams({ q: query, limit })
      : '/works?' +
        new URLSearchParams({
          'query.bibliographic': query,
          rows: limit,
          select: 'DOI,title,container-title,issued,publisher',
        })
  const body = local
    ? new URLSearchParams({ q: query, format: 'json', categories: 'general', safesearch: '1' }).toString()
    : undefined
  return resultsFor(provider, await searchJson(provider, path, signal, appPort, body))
}

async function searchJson(
  provider: WebSearchProvider,
  path: string,
  signal: AbortSignal,
  appPort?: number,
  body?: string,
): Promise<unknown> {
  const local = provider === 'searxng'
  const host =
    provider === 'wikipedia'
      ? 'en.wikipedia.org'
      : provider === 'wikidata'
        ? 'www.wikidata.org'
        : 'api.crossref.org'
  const port = local ? searxngPort(appPort) : 443
  const hostname = local ? '127.0.0.1' : await publicDestination(host)
  signal.throwIfAborted()
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = (local ? http : https).request(
      {
        hostname,
        port,
        path,
        signal,
        method: local ? 'POST' : 'GET',
        agent: false,
        ...(local ? {} : { servername: host, rejectUnauthorized: true }),
        headers: {
          Host: local ? '127.0.0.1:' + port : host,
          Accept: 'application/json',
          'Accept-Encoding': 'identity',
          'User-Agent': agent,
          ...(body
            ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }
            : {}),
        },
      },
      resolve,
    )
    request.once('error', reject)
    request.once('upgrade', (_, socket) => {
      socket.destroy()
      reject(new SearchError('The search provider returned an unsupported response.'))
    })
    request.end(body)
  })
  try {
    const status = response.statusCode
    const headers = response.headers
    if (status === 429 || (status === 503 && headers['retry-after'])) {
      const after = headers['retry-after'] || ''
      const seconds = /^\d+$/.test(after) ? Number(after) : Math.ceil((Date.parse(after) - Date.now()) / 1000)
      const retry = Number.isSafeInteger(seconds) ? Math.max(1, seconds) : 60
      throw new SearchError('The provider is busy. Wait before searching again or try another source.', 429, retry)
    }
    if (local && status === 403) throw new SearchError('Allow JSON results in your SearXNG search formats.')
    if (status !== 200) throw new SearchError('The search provider is unavailable. Try another source.')
    if (
      !/^application\/json(?:\s*;|$)/i.test(headers['content-type'] || '') ||
      (headers['content-encoding'] || 'identity').toLowerCase() !== 'identity'
    ) {
      throw new SearchError('The provider did not return JSON results.')
    }
    const tooLarge = new SearchError('The results were too large. Try a more specific search.')
    if (Number(headers['content-length']) > responseLimit) throw tooLarge
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of response) {
      size += chunk.length
      if (size > responseLimit) throw tooLarge
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } finally {
    response.destroy()
  }
}

export function searchRouter() {
  const router = Router()
  const nextAllowed = new Map<WebSearchProvider, number>()
  const readings = new SearchReadings()
  let active: AbortController | undefined
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (req.method === 'POST' && (req.get('X-OpenDawn') !== '1' || !req.is('application/json')))
      return res.status(403).json({ error: 'Use the search dialog.' })
    next()
  })
  readings.mount(router)
  router.post('/', async (req, res) => {
    const parsed = input.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'Choose a source and enter a short search.' })
    const { provider, query } = parsed.data
    const research = req.get('X-OpenDawn-Research') === '1'
    const wait = (nextAllowed.get(provider) || 0) - Date.now()
    if (active || wait > 0) {
      return res
        .set('Retry-After', String(Math.max(1, Math.ceil(wait / 1000))))
        .status(429)
        .json({ error: 'Please wait a moment before searching again.' })
    }
    const controller = new AbortController()
    active = controller
    const timer = setTimeout(() => controller.abort(), maxWait)
    const closed = () => controller.abort()
    res.once('close', closed)
    try {
      // DNS resolution can outlive the request. Return promptly and check
      // the signal again before opening a connection.
      const timeout = new Promise<never>((_, reject) =>
        controller.signal.addEventListener(
          'abort',
          () => reject(new SearchError('Search timed out. Try again or switch sources.', 504)),
          { once: true },
        ),
      )
      const data = await Promise.race([
        requestSearch(provider, query, req.socket.localPort, controller.signal),
        timeout,
      ])
      if (!res.destroyed && !controller.signal.aborted) {
        const offer = research && provider !== 'crossref' ? readings.offer(data.results) : undefined
        res.json({ ...data, offer })
      }
    } catch (error) {
      if (res.destroyed) return
      const issue =
        error instanceof SearchError
          ? error
          : new SearchError('Couldn’t reach the search provider. Check your connection or try another source.')
      if (issue.retry) {
        nextAllowed.set(provider, Date.now() + issue.retry * 1000)
        res.set('Retry-After', String(issue.retry))
      }
      res.status(issue.status).json({ error: issue.message })
    } finally {
      clearTimeout(timer)
      res.off('close', closed)
      nextAllowed.set(provider, Math.max(nextAllowed.get(provider) || 0, Date.now() + 1000))
      active = undefined
    }
  })
  return Object.assign(router, {
    consumeResearch: readings.consume,
    clearResearch() {
      active?.abort()
      readings.clear()
    },
  })
}

/** Resolve a public organization name without querying commercial search or
 * sending its prospective website any traffic. Only an opaque Wikidata item ID
 * can enter the second request. Returned URLs remain untrusted suggestions. */
async function findSite(query: string, signal: AbortSignal): Promise<WebSearchResponse> {
  const lookup = async (params: Record<string, string>) => {
    // This is an interactive lookup while someone waits in the dialog.
    // There is no scheduled collection, speculative fetch or retry loop.
    const path = '/w/api.php?' + new URLSearchParams({ ...params, format: 'json' })
    const result = record(await searchJson('wikidata', path, signal))
    if (result.error) throw new SearchError('Wikidata is unavailable. Try again later.')
    return result
  }
  const { search } = await lookup({
    action: 'wbsearchentities',
    search: query,
    language: 'en',
    type: 'item',
    limit: '5',
  })
  if (!Array.isArray(search)) throw new SearchError('Wikidata returned unreadable matches.')
  const candidates = search
    .slice(0, 5)
    .flatMap((value) => {
      const item = record(value)
      const id = item.id
      const title = plain(item.label, 160)
      if (!title || typeof id !== 'string' || !/^Q[1-9]\d{0,11}$/.test(id)) return []
      const description = plain(item.description)
      const commercial =
        /\b(?:compan(?:y|ies)|business|startup|corporation|software|app|organization|platform|service|enterprise|provider|nonprofit)\b/i.test(
          description,
        )
      const exact = title.toLowerCase() === query.toLowerCase()
      // Prefer the closest name. For ambiguous names such as a common noun
      // and its namesake company, use the description to break ties.
      return [{ id, title, description, score: Number(exact) * 2 + Number(commercial) }]
    })
    .sort((a, b) => b.score - a.score)
  const match = candidates[0]
  if (!match) return { results: [] }
  await pause(1000, undefined, { signal })
  const { claims } = await lookup({ action: 'wbgetclaims', entity: match.id, property: 'P856' })
  const records = record(claims).P856
  if (!Array.isArray(records)) return { results: [] }
  const choices = records
    .slice(0, 40)
    .flatMap((entry) => {
      const claim = record(entry)
      const snak = record(claim.mainsnak)
      const value = record(snak.datavalue)
      if (
        !['normal', 'preferred'].includes(String(claim.rank)) ||
        Object.hasOwn(record(claim.qualifiers), 'P582') ||
        snak.property !== 'P856' ||
        snak.snaktype !== 'value' ||
        snak.datatype !== 'url' ||
        value.type !== 'string' ||
        typeof value.value !== 'string'
      )
        return []
      const url = researchAddress(value.value, match.title)
      if (!url || comparisonUrl(url) !== url) return []
      return [{ url, preferred: claim.rank === 'preferred' }]
    })
    .sort((a, b) => Number(b.preferred) - Number(a.preferred))
  const urls = [...new Set(choices.map(({ url }) => url))].slice(0, 3)
  return {
    results: urls.map((url) => ({
      title: match.title,
      url,
      snippet: [match.description, 'Wikidata ' + match.id].filter(Boolean).join(' · '),
    })),
  }
}
