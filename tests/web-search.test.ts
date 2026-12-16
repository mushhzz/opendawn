import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { EventEmitter, once } from 'node:events'
import http, { type IncomingMessage } from 'node:http'
import https, { type RequestOptions } from 'node:https'
import { Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import express from 'express'
import { searchRouter } from '../server/browser/search.ts'
import { webSearchQueryLimit, webSearchResultLimit } from '../shared/web-search.ts'

async function serve(t: TestContext, app: express.Express) {
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return 'http://127.0.0.1:' + address.port
}

async function client(t: TestContext) {
  const app = express()
  app.use(express.json())
  app.use('/api/web-search', searchRouter())
  const origin = await serve(t, app)
  const url = origin + '/api/web-search'
  const post = (data: unknown, signal?: AbortSignal) =>
    fetch(url, {
      method: 'POST',
      signal,
      headers: {
        'X-OpenDawn': '1',
        'Content-Type': 'application/json',
        Cookie: 'private=local',
        Authorization: 'local',
      },
      body: JSON.stringify(data),
    })
  return { origin, url, post }
}

const wiki = { provider: 'wikipedia', query: '   Stars & space   ' }
const papers = { provider: 'crossref', query: 'planetary orbits' }
const general = { provider: 'searxng', query: 'cities & skies' }

function fixture(t: TestContext, data: unknown = {}, statusCode = 200, headers: Record<string, string> = {}) {
  const requests: RequestOptions[] = []
  const names: string[] = []
  t.mock.method(dns, 'lookup', async (name: string) => {
    names.push(name)
    return [{ address: '8.8.8.8' }]
  })
  t.mock.method(https, 'request', (options: RequestOptions, deliver: (value: IncomingMessage) => void) => {
    requests.push(options)
    return Object.assign(new EventEmitter(), {
      end: () => {
        const response = Readable.from([Buffer.from(typeof data === 'string' ? data : JSON.stringify(data))])
        deliver(
          Object.assign(response, {
            statusCode,
            headers: { 'content-type': 'application/json; charset=utf-8', 'set-cookie': 'discard=1', ...headers },
          }) as unknown as IncomingMessage,
        )
      },
    })
  })
  return { requests, names }
}

function isolateConfig(t: TestContext) {
  const saved = process.env.OPENDAWN_SEARXNG_URL
  delete process.env.OPENDAWN_SEARXNG_URL
  t.after(() => {
    if (saved === undefined) delete process.env.OPENDAWN_SEARXNG_URL
    else process.env.OPENDAWN_SEARXNG_URL = saved
  })
}

test('a search requires an explicit JSON POST for one provider and a bounded query', async (t) => {
  const { names, requests } = fixture(t)
  const { post, url } = await client(t)
  assert.equal((await fetch(url + '?q=example')).status, 404)
  assert.equal((await fetch(url, { method: 'POST', body: JSON.stringify(wiki) })).status, 403)
  for (const body of [
    { ...wiki, query: '    ' },
    { ...wiki, query: 'a'.repeat(webSearchQueryLimit + 1) },
    { ...wiki, query: 'topic\nanother' },
    { ...wiki, query: 'a\u202eb' },
    { ...wiki, key: 'unused' },
    { ...wiki, provider: 'example' },
    { ...general, url: 'http://127.0.0.1:9000' },
  ])
    assert.equal((await post(body)).status, 400)
  assert.deepEqual(names, [])
  assert.deepEqual(requests, [])
})

test('Wikipedia uses pinned HTTPS, returns bounded plain text and never opens any result', async (t) => {
  const page = {
    title: 'A <b>star</b> &amp; space',
    key: 'Star_(space)',
    excerpt: '<span class="searchmatch">Sun</span> &#x26; sky\u202e',
    thumbnail: 'https://invalid.example/pixel',
  }
  const { names, requests } = fixture(t, {
    pages: [
      null,
      {},
      { ...page, key: 'Special:Random' },
      { ...page, key: '../../redirect' },
      page,
      page,
      ...Array.from({ length: 16 }, (_, i) => ({
        key: 'sky_' + i,
        title: 'A'.repeat(400),
        description: 'B'.repeat(800),
      })),
    ],
  })
  const { post } = await client(t)
  const response = await post(wiki)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('set-cookie'), null)
  const { results } = await response.json()
  assert.equal(results.length, webSearchResultLimit)
  assert.deepEqual(results[0], {
    title: 'A star & space',
    url: 'https://en.wikipedia.org/wiki/Star_(space)',
    snippet: 'Sun & sky',
  })
  assert.equal(results[1].title.length, 180)
  assert.equal(results[1].snippet.length, 280)
  assert.deepEqual(names, ['en.wikipedia.org.'])
  assert.equal(requests.length, 1)
  const req = requests[0]
  assert.equal(req.hostname, '8.8.8.8')
  assert.equal(req.servername, 'en.wikipedia.org')
  assert.equal(req.rejectUnauthorized, true)
  assert.equal(req.method, 'GET')
  assert.equal(req.path, '/w/rest.php/v1/search/page?q=Stars+%26+space&limit=8')
  assert.doesNotMatch(JSON.stringify(req.headers), /cookie|authoriz|private|referer/i)
  assert.equal((await post(wiki)).status, 429)
  assert.equal(requests.length, 1)
})

test('Crossref reconstructs DOI links and shows real publication metadata', async (t) => {
  const item = {
    title: ['<i>Planetary</i> motion'],
    DOI: '10.5555/example(2)',
    URL: 'https://bad.example/tracking',
    'container-title': ['Sky Journal'],
    issued: { 'date-parts': [[2026, 1, 1]] },
    publisher: 'Observatory',
  }
  const { names, requests } = fixture(t, {
    message: {
      items: [item, item, { ...item, DOI: '../bad' }, { ...item, DOI: '10.1000/../bad' }, { title: [] }],
    },
  })
  const { post } = await client(t)
  const response = await post(papers)
  assert.deepEqual(await response.json(), {
    results: [
      {
        url: 'https://doi.org/10.5555/example(2)',
        title: 'Planetary motion',
        snippet: 'Sky Journal · Observatory · 2026',
      },
    ],
  })
  assert.deepEqual(names, ['api.crossref.org.'])
  assert.equal(requests[0].servername, 'api.crossref.org')
  assert.match(requests[0].path!, /^\/works\?query\.bibliographic=planetary\+orbits&rows=8&select=/)
})

test('SearXNG requires an operator-selected loopback port outside OpenDawn', async (t) => {
  isolateConfig(t)
  const { names, requests } = fixture(t)
  const local = t.mock.method(http, 'request', () => {
    throw new Error('Unexpected local call')
  })
  for (const unsafe of [
    '',
    'http://127.0.0.1:80',
    'http://localhost:8157',
    'http://127.0.0.1:70000',
    'https://search.example.org/',
    'http://secret@127.0.0.1:8080/',
    'http://127.0.0.1:8200/custom',
    'self',
  ]) {
    const { origin, post } = await client(t)
    process.env.OPENDAWN_SEARXNG_URL = unsafe === 'self' ? origin : unsafe
    const res = await post(general)
    assert.equal(res.status, 409)
    assert.doesNotMatch(await res.text(), /secret|cities|8157|8200|70000/)
  }
  assert.equal(local.mock.callCount(), 0)
  assert.deepEqual(names, [])
  assert.deepEqual(requests, [])
})

test('local SearXNG receives only form fields and returns ordinary HTTPS destinations', async (t) => {
  isolateConfig(t)
  const { names, requests } = fixture(t)
  const local = express()
  local.use(express.urlencoded({ extended: false }))
  const calls: { body: unknown; headers: unknown }[] = []
  local.post('/search', (req, res) => {
    calls.push({ body: req.body, headers: req.headers })
    const urls = [
      'https://example.org/observatory#sky',
      'https://example.org/observatory',
      'https://localhost/',
      'https://user:secret@example.org/',
      'http://example.org/public',
      'https://example.org/article?token=abc',
      'https://127.0.0.1/',
      'https://example.org/login',
      'https://example.org/file.zip',
      'javascript:alert(1)',
    ]
    res.json({ results: urls.map((url) => ({ url, title: 'Night skies', content: 'Look <b>up</b>.' })) })
  })
  process.env.OPENDAWN_SEARXNG_URL = await serve(t, local)
  const { post } = await client(t)
  const response = await post(general)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    results: [{ url: 'https://example.org/observatory', title: 'Night skies', snippet: 'Look up.' }],
  })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body, { q: general.query, format: 'json', categories: 'general', safesearch: '1' })
  assert.doesNotMatch(JSON.stringify(calls[0].headers), /cookie|authoriz|private|referer/i)
  assert.deepEqual(names, [])
  assert.deepEqual(requests, [])
})

for (const [name, status, data, headers] of [
  ['redirects', 302, 'body-private', { location: 'https://example.org/trap' }],
  ['HTML', 200, 'body-private', { 'content-type': 'text/html' }],
  ['oversized declarations', 200, 'body-private', { 'content-length': '5000000' }],
  ['oversized streams', 200, ' '.repeat(1024 * 1024 + 1), {}],
  ['invalid JSON', 200, 'body-private', {}],
  ['bad payloads', 200, { pages: 'body-private' }, {}],
  ['provider limits', 429, 'body-private', { 'retry-after': '20' }],
] as const)
  test('search rejects ' + name + ' without leaking responses or retrying', async (t) => {
    const { requests } = fixture(t, data, status, headers)
    const { post } = await client(t)
    const response = await post(wiki)
    assert.equal(response.status, status === 429 ? 429 : 502)
    assert.doesNotMatch(await response.text(), /body-private|Stars|trap/)
    if (status === 429) {
      assert.equal(response.headers.get('retry-after'), '20')
      assert.ok(Number((await post(wiki)).headers.get('retry-after')) > 1)
    }
    assert.equal(requests.length, 1)
  })

test('a stalled lookup times out, refuses concurrent searches and never opens a late connection', async (t) => {
  const { post } = await client(t)
  const started = Promise.withResolvers<void>()
  const lookup = Promise.withResolvers<Array<{ address: string }>>()
  t.mock.method(dns, 'lookup', () => {
    started.resolve()
    return lookup.promise
  })
  const request = t.mock.method(https, 'request', () => {
    throw new Error('Unexpected request')
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = post(wiki)
  await started.promise
  assert.equal((await post(papers)).status, 429)
  t.mock.timers.tick(10_001)
  const response = await pending
  assert.equal(response.status, 504)
  lookup.resolve([{ address: '8.8.8.8' }])
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(request.mock.callCount(), 0)
})

test('disconnects abort the in-flight provider request', async (t) => {
  const { post } = await client(t)
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8' }])
  const started = Promise.withResolvers<void>()
  const cancelled = Promise.withResolvers<void>()
  t.mock.method(https, 'request', (options: RequestOptions) => {
    const request = new EventEmitter()
    options.signal?.addEventListener('abort', () => {
      request.emit('error', new Error('Cancelled'))
      cancelled.resolve()
    })
    return Object.assign(request, { end: () => started.resolve() })
  })
  const controller = new AbortController()
  const pending = post(wiki, controller.signal)
  await started.promise
  controller.abort()
  await assert.rejects(pending, /aborted/i)
  await cancelled.promise
})

test('Wikidata chooses an organization, requests only its website claims and never visits returned links', async (t) => {
  const site = (value: string, rank = 'normal') => ({
    rank,
    mainsnak: {
      property: 'P856',
      datatype: 'url',
      snaktype: 'value',
      datavalue: { value, type: 'string' },
    },
  })
  const { names, requests } = fixture(t, {
    search: [
      { id: 'Q5&entity=Q2', label: 'Cobalt', description: 'Software company' },
      { id: 'Q123', label: 'Cobalt', description: 'A colour' },
      {
        id: 'Q456',
        label: '<em>Cobalt</em>',
        description: 'Software company',
        url: 'https://untrusted.example.com/',
      },
    ],
    claims: {
      P856: [
        site('https://ordinary.example.org/'),
        site('https://preferred.example.org/', 'preferred'),
        site('https://deprecated.example.org/', 'deprecated'),
        { ...site('https://former.example.org/'), qualifiers: { P582: [{}] } },
        site('http://insecure.example.org/'),
        site('https://bad.example.org/login'),
        site('https://bad.example.org/pricing?ref=1'),
        site('https://bad.example.org/checkout'),
        site('https://safe:unsafe@bad.example.org/'),
        site('https://ordinary.example.org/'),
        site('https://127.0.0.1/'),
      ],
      P000: [site('https://extra.example.com/')],
    },
  })
  const { post } = await client(t)
  const result = await post({ provider: 'wikidata', query: 'Cobalt' })
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), {
    results: [
      { title: 'Cobalt', url: 'https://preferred.example.org/', snippet: 'Software company · Wikidata Q456' },
      { title: 'Cobalt', url: 'https://ordinary.example.org/', snippet: 'Software company · Wikidata Q456' },
    ],
  })
  assert.deepEqual(names, ['www.wikidata.org.', 'www.wikidata.org.'])
  assert.equal(requests.length, 2)
  for (const req of requests) {
    assert.equal(req.method, 'GET')
    assert.equal(req.servername, 'www.wikidata.org')
    assert.equal(req.hostname, '8.8.8.8')
    assert.equal(req.agent, false)
    assert.equal(req.rejectUnauthorized, true)
    assert.doesNotMatch(JSON.stringify(req.headers), /cookie|authorization|private|cobalt/i)
  }
  assert.equal(
    requests[0].path,
    '/w/api.php?action=wbsearchentities&search=Cobalt&language=en&type=item&limit=5&format=json',
  )
  assert.equal(requests[1].path, '/w/api.php?action=wbgetclaims&entity=Q456&property=P856&format=json')
})

test('invalid item IDs cannot change the Wikidata lookup destination or append query parameters', async (t) => {
  const { requests } = fixture(t, {
    search: ['Q1&url=x', 'https://untrusted.example.org/', 'Q01', 'q4', 'Q1/../action', 'Q1\n'].map((id) => ({
      id,
      label: 'Demo',
    })),
  })
  const { post } = await client(t)
  const reply = await post({ provider: 'wikidata', query: 'Demo & data' })
  assert.equal(reply.status, 200)
  assert.deepEqual(await reply.json(), { results: [] })
  assert.equal(requests.length, 1)
  assert.match(requests[0].path!, /search=Demo\+%26\+data&language=en/)
})

test('cancelling Wikidata while waiting for the matched item prevents a second request', async (t) => {
  const { requests } = fixture(t, { search: [{ id: 'Q1', label: 'Company' }] })
  const { post } = await client(t)
  const controller = new AbortController()
  const pending = post({ provider: 'wikidata', query: 'Company' }, controller.signal)
  const until = Date.now() + 3000
  while (!requests.length && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(requests.length, 1)
  const aborted = new Promise<void>((resolve) => {
    if (requests[0].signal?.aborted) resolve()
    else requests[0].signal?.addEventListener('abort', () => resolve(), { once: true })
  })
  controller.abort()
  await assert.rejects(pending, /abort/i)
  await aborted
  assert.equal(requests.length, 1)
})
