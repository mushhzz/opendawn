import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { EventEmitter, once } from 'node:events'
import http, { type IncomingMessage } from 'node:http'
import https, { type RequestOptions } from 'node:https'
import { Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import express from 'express'
import { searchRouter } from '../server/browser/search.ts'
import { comparisonUrl, type ComparisonView, type SearchOffer, type SearchReview } from '../shared/browser.ts'

const wiki = { provider: 'wikipedia', query: 'lunar eclipses' }
const text = 'A lunar eclipse occurs when the Moon moves into the shadow of Earth.'
const page =
  '<html><head><title>Moon &amp; Earth</title><script>untrusted script</script></head>' +
  '<body><nav>untrusted navigation</nav><main><p>A lunar <b>eclipse</b> occurs when the Moon moves into the shadow of Earth.</p>' +
  '<input value="hidden"><form>private text</form><div hidden>hidden 1</div><div aria-hidden="true">hidden 2</div>' +
  '<iframe src="https://invalid.example/"></iframe><img src="https://invalid.example/pixel">' +
  '<a style="display:none">untrusted</a></main></body></html>'
const pages = ['Moon', 'Earth', 'Sun', 'Venus', 'Sign_in'].map((key) => ({
  key,
  title: key,
  excerpt: 'Index snippet only',
}))
const ok = [{ address: '8.8.8.8' }]
type Document = { status?: number; raw?: string; headers?: Record<string, string> }
const response = (raw: string, headers: Record<string, string>, statusCode = 200) =>
  Object.assign(Readable.from([Buffer.from(raw)]), { headers, statusCode }) as unknown as IncomingMessage

async function fixture(t: TestContext) {
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const names: string[] = []
  const documents: Document[] = []
  const reads: RequestOptions[] = []
  const controls = {
    lookup: async () => ok,
    wait: async (_request: RequestOptions) => {},
  }
  t.mock.method(dns, 'lookup', async (name: string) => {
    names.push(name)
    return controls.lookup()
  })
  t.mock.method(https, 'request', (options: RequestOptions, deliver: (r: IncomingMessage) => void) => {
    assert.ok(['api.crossref.org', 'en.wikipedia.org'].includes(options.servername!))
    const data =
      options.servername === 'en.wikipedia.org'
        ? { pages }
        : { message: { items: [{ title: ['Paper'], DOI: '10.5555/moon' }] } }
    return Object.assign(new EventEmitter(), {
      end: () => deliver(response(JSON.stringify(data), { 'content-type': 'application/json' })),
    })
  })
  t.mock.method(https, 'get', (options: RequestOptions, deliver: (r: IncomingMessage) => void) => {
    reads.push(options)
    const doc = documents.shift()
    const request = new EventEmitter()
    void controls.wait(options).then(() => {
      if (!options.signal?.aborted)
        deliver(
          response(
            doc?.raw ?? page,
            { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'unsafe=1', ...doc?.headers },
            doc?.status,
          ),
        )
    })
    return request
  })
  const api = searchRouter()
  const app = express()
  app.use(express.json())
  app.use('/api/web-search', api)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    api.clearResearch()
    server.closeAllConnections()
    server.close()
  })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const endpoint = 'http://127.0.0.1:' + addr.port + '/api/web-search'
  const post = (action: string, body: unknown, signal?: AbortSignal) =>
    fetch(endpoint + action, {
      method: 'POST',
      headers: {
        'X-OpenDawn': '1',
        'X-OpenDawn-Research': '1',
        'Content-Type': 'application/json',
        Cookie: 'private=1',
        Authorization: 'secret',
      },
      body: JSON.stringify(body),
      signal,
    })
  const advance = (ms: number) => {
    clock += ms
  }
  const search = async () => {
    advance(1001)
    const res = await post('', wiki)
    assert.equal(res.status, 200)
    const { offer } = (await res.json()) as { offer: SearchOffer }
    assert.ok(offer)
    return { group: offer.group, choices: offer.keys.filter((key) => typeof key === 'string'), offer }
  }
  return { endpoint, api, reads, names, documents, post, search, advance, controls }
}

test('search reading only accepts unique keys from the reviewed result set and shares fetched selections once', async (t) => {
  const { api, reads, search, post, endpoint, documents, advance } = await fixture(t)
  const { group, choices, offer } = await search()
  assert.equal(offer.keys.length, 5)
  assert.equal(offer.keys[4], null)
  assert.equal(reads.length, 0)
  const invalid = await fetch(endpoint + '/read', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ group, choices: [choices[0]] }),
  })
  assert.equal(invalid.status, 403)
  for (const action of ['/read', '/share', '/cancel']) assert.equal((await fetch(endpoint + action)).status, 404)
  const other = await search()
  for (const input of [
    { group, choices },
    { group, choices: [] },
    { group, choices: [choices[0], choices[0]] },
    { group, choices: [other.choices[0]] },
    { group, choices: [choices[0]], url: 'https://example.org/' },
    { group, choices: ['http://127.0.0.1/'] },
    { group, choices: [choices[0]], text: 'injected' },
  ])
    assert.equal((await post('/read', input)).status, 400)
  const selection = { group, choices: choices.slice(0, 3) }
  assert.equal((await post('/share', selection)).status, 410)
  assert.equal(reads.length, 0)
  documents.push(
    {},
    { status: 302, headers: { location: 'https://private.example/' }, raw: 'secret' },
    { raw: page.replace('Moon &amp; Earth', 'The Sun') },
  )
  const res = await post('/read', selection)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.equal(res.headers.get('set-cookie'), null)
  const { results } = (await res.json()) as SearchReview
  assert.equal(results.length, 3)
  assert.equal(results[0].text, text)
  assert.equal(results[0].title, 'Moon & Earth')
  assert.match(results[1].error!, /redirect/i)
  assert.doesNotMatch(
    JSON.stringify(results),
    /secret|untrusted|hidden|Index snippet|private\.example|invalid\.example/,
  )
  assert.deepEqual(
    reads.map((r) => r.path),
    ['/wiki/Moon', '/wiki/Earth', '/wiki/Sun'],
  )
  for (const r of reads) {
    assert.equal(r.hostname, '8.8.8.8')
    assert.equal(r.servername, 'en.wikipedia.org')
    assert.equal(r.rejectUnauthorized, true)
    assert.equal(r.agent, false)
    assert.equal(r.method, 'GET')
    assert.doesNotMatch(JSON.stringify(r.headers), /cookie|authorization|private|referer|secret|lunar/i)
  }
  assert.equal((await post('/read', selection)).status, 410)
  assert.equal((await post('/share', selection)).status, 400)
  const approved = { group, choices: [choices[2]] }
  assert.equal((await post('/share', { ...approved, text: 'forged' })).status, 400)
  assert.equal((await post('/share', { ...approved, choices: [choices[3]] })).status, 400)
  const { token } = await (await post('/share', approved)).json()
  assert.equal(typeof token, 'string')
  assert.equal((await post('/share', approved)).status, 410)
  assert.equal(searchRouter().consumeResearch(token), undefined)
  assert.equal(api.consumeResearch(group), undefined)
  assert.deepEqual(api.consumeResearch(token), {
    title: 'The Sun',
    url: 'https://en.wikipedia.org/wiki/Sun',
    text,
    links: [],
  })
  assert.equal(api.consumeResearch(token), undefined)
  advance(1100)
  const cross = await post('', { ...wiki, provider: 'crossref' })
  assert.equal((await cross.json()).offer, undefined)
  assert.equal(reads.length, 3)
})

test('three approved sources retain exact URLs, bounded text and stable order', async (t) => {
  const { api, search, post, documents } = await fixture(t)
  const { group, choices } = await search()
  const selection = { group, choices: choices.slice(0, 3).reverse() }
  documents.push(
    { raw: '<p>' + text.repeat(100) + '</p>' },
    { raw: 'Earth has one moon.', headers: { 'content-type': 'text/plain' } },
    {},
  )
  const review = (await (await post('/read', selection)).json()) as SearchReview
  assert.equal(review.results[0].text?.length, 3200)
  assert.equal(review.results[1].text, 'Earth has one moon.')
  const { token } = await (await post('/share', selection)).json()
  const reading = api.consumeResearch(token)
  assert.ok(reading)
  assert.deepEqual(
    [reading, ...reading.sources!].map((item) => item.url),
    ['Moon', 'Earth', 'Sun'].map((title) => 'https://en.wikipedia.org/wiki/' + title),
  )
  assert.equal(reading.sources?.length, 2)
  assert.doesNotMatch(JSON.stringify(reading), /Index snippet|group|key"/)
})

test('SearXNG groups check every distinct host and keep DOI links on the single-page route', async (t) => {
  const { api, reads, names, controls, post } = await fixture(t)
  const saved = process.env.OPENDAWN_SEARXNG_URL
  process.env.OPENDAWN_SEARXNG_URL = 'http://127.0.0.1:17777'
  t.after(() => {
    if (saved === undefined) delete process.env.OPENDAWN_SEARXNG_URL
    else process.env.OPENDAWN_SEARXNG_URL = saved
  })
  const urls = [
    'https://science.example.org/moon',
    'https://local.example.net/sky',
    'https://museum.example.com/sun',
    'https://doi.org/10.1111/demo',
  ]
  const results = urls.map((url) => ({ url, title: 'A reference' }))
  t.mock.method(http, 'request', (options: RequestOptions, deliver: (r: IncomingMessage) => void) => {
    assert.equal(options.hostname, '127.0.0.1')
    assert.equal(options.path, '/search')
    assert.doesNotMatch(JSON.stringify(options.headers), /opendawn-research|authorization|cookie/i)
    return Object.assign(new EventEmitter(), {
      end: () => deliver(response(JSON.stringify({ results }), { 'content-type': 'application/json' })),
    })
  })
  const offered = await post('', { provider: 'searxng', query: 'eclipses' })
  const { offer } = (await offered.json()) as { offer: SearchOffer }
  assert.equal(offer.keys[3], null)
  assert.deepEqual(names, [])
  controls.lookup = async () => (names.at(-1) === 'local.example.net.' ? [{ address: '127.0.0.1' }] : ok)
  const selection = { group: offer.group, choices: offer.keys.slice(0, 3) }
  const { results: preview } = (await (await post('/read', selection)).json()) as SearchReview
  assert.deepEqual(names, ['science.example.org.', 'local.example.net.', 'museum.example.com.'])
  assert.deepEqual(
    reads.map((item) => item.servername),
    ['science.example.org', 'museum.example.com'],
  )
  assert.ok(preview[1].error)
  const { token } = await (
    await post('/share', { group: offer.group, choices: [offer.keys[0], offer.keys[2]] })
  ).json()
  const reading = api.consumeResearch(token)
  assert.deepEqual([reading?.url, reading?.sources?.[0].url], [urls[0], urls[2]])
})

test('mixed private DNS, downloads, excessive size and unreadable article bodies are never shareable', async (t) => {
  const { search, post, documents, reads, controls } = await fixture(t)
  let { group, choices } = await search()
  controls.lookup = async () => [...ok, { address: '192.168.1.2' }]
  const blocked = await post('/read', { group, choices: choices.slice(0, 2) })
  assert.equal(reads.length, 0)
  assert.ok(((await blocked.json()) as SearchReview).results.every((result) => result.error))
  controls.lookup = async () => ok
  const batches: Document[][] = [
    [
      { headers: { 'content-length': '3000000' } },
      { raw: 'x'.repeat(2097153) },
      { headers: { 'content-encoding': 'gzip' } },
    ],
    [
      { headers: { 'content-disposition': 'attachment' } },
      { raw: '<script>not an article</script>' },
      { headers: { 'content-type': 'application/json' } },
    ],
  ]
  for (const batch of batches) {
    const next = await search()
    group = next.group
    choices = next.choices.slice(0, 3)
    documents.push(...batch)
    const { results } = (await (await post('/read', { group, choices })).json()) as SearchReview
    assert.ok(results.every((item) => item.error && !item.text))
    assert.equal((await post('/share', { group, choices })).status, 400)
  }
})

test('expiry, explicit discard and workspace reset invalidate both staged pages and one-use tokens', async (t) => {
  const { api, search, post, advance, reads } = await fixture(t)
  for (const stop of ['choose', 'review', 'token', 'discard', 'reset']) {
    const { group, choices } = await search()
    const input = { group, choices: choices.slice(0, 1) }
    if (stop === 'choose') {
      advance(300_001)
      assert.equal((await post('/read', input)).status, 410)
      assert.equal(reads.length, 0)
      continue
    }
    assert.equal((await post('/read', input)).status, 200)
    if (stop === 'review') {
      advance(300_001)
      assert.equal((await post('/share', input)).status, 410)
      continue
    }
    const { token } = await (await post('/share', input)).json()
    assert.ok(token)
    if (stop === 'token') advance(60_001)
    if (stop === 'discard') assert.equal((await post('/cancel', { group })).status, 204)
    if (stop === 'reset') api.clearResearch()
    assert.equal(api.consumeResearch(token), undefined)
  }
})

for (const method of ['cancel', 'disconnect', 'reset'])
  test('in-flight research stops on ' + method + ' without visiting later pages', async (t) => {
    const { api, reads, post, search, controls } = await fixture(t)
    const { group, choices } = await search()
    const second = await search()
    const started = Promise.withResolvers<void>()
    const stopped = Promise.withResolvers<void>()
    controls.wait = async (options) => {
      started.resolve()
      await new Promise<void>((resolve) =>
        options.signal?.addEventListener('abort', () => {
          resolve()
          stopped.resolve()
        }),
      )
    }
    const input = { group, choices: choices.slice(0, 3) }
    const control = new AbortController()
    const pending = post('/read', input, control.signal)
    await started.promise
    assert.equal((await post('/read', input)).status, 410)
    assert.equal((await post('/read', { group: second.group, choices: [second.choices[0]] })).status, 429)
    if (method === 'disconnect') {
      control.abort()
      await assert.rejects(pending, /aborted/i)
    } else {
      if (method === 'reset') api.clearResearch()
      else assert.equal((await post('/cancel', { group })).status, 204)
      assert.equal((await pending).status, 410)
    }
    await stopped.promise
    assert.equal((await post('/share', input)).status, 410)
    assert.equal(reads.length, 1)
  })

test('DNS timeout ends the read and prevents late connections', async (t) => {
  const { post, search, controls, reads } = await fixture(t)
  const { group, choices } = await search()
  const started = Promise.withResolvers<void>()
  const late = Promise.withResolvers<typeof ok>()
  controls.lookup = async () => {
    started.resolve()
    return late.promise
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = post('/read', { group, choices: [choices[0]] })
  await started.promise
  t.mock.timers.tick(9001)
  const { results } = (await (await pending).json()) as SearchReview
  assert.match(results[0].error!, /too long/)
  late.resolve(ok)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(reads.length, 0)
})

test('read attempts have a rolling limit independent of provider searches', async (t) => {
  const { post, search, reads, advance } = await fixture(t)
  for (let i = 0; i < 4; i++) {
    const { group, choices } = await search()
    assert.equal((await post('/read', { group, choices: choices.slice(0, 3) })).status, 200)
    await post('/cancel', { group })
  }
  const { group, choices } = await search()
  const selection = { group, choices: choices.slice(0, 1) }
  assert.equal((await post('/read', selection)).status, 429)
  assert.equal(reads.length, 12)
  advance(60_001)
  assert.equal((await post('/read', selection)).status, 200)
  assert.equal(reads.length, 13)
})

const startPages = Array.from({ length: 6 }, (_, i) => 'https://site' + (i + 1) + '.example.org/')
type Post = Awaited<ReturnType<typeof fixture>>['post']
async function plan(post: Post, urls = startPages, focus = 'pricing') {
  const reply = await post('/compare/plan', { urls, focus })
  assert.equal(reply.status, 200)
  return (await reply.json()) as ComparisonView
}
function stepBody(view: ComparisonView, key?: string) {
  return { group: view.group, cursor: view.cursor, key: key || view.pages.find((p) => p.state === 'queued')!.key }
}
async function advancePlan(post: Post, view: ComparisonView, key?: string, skip?: boolean) {
  const reply = await post('/compare/step', { ...stepBody(view, key), skip })
  assert.equal(reply.status, 200)
  return (await reply.json()) as ComparisonView
}

test('comparison preview stays offline, requires canonical distinct addresses, and binds each step to a server key and cursor', async (t) => {
  const { post, endpoint, names, reads } = await fixture(t)
  const supplied = { urls: startPages, focus: 'pricing' }
  assert.equal(comparisonUrl('  ExAmPle.org  '), 'https://example.org/')
  for (const unsafe of [
    'https://user:password@site1.example.org/',
    'http://site1.example.org/',
    'https://localhost/',
    'https://10.0.0.7/',
    'https://site1.example.org:8443/',
    'https://site1.example.org/order',
    'https://site1.example.org/sigN-in',
    'https://site1.example.org/abc?private=value',
    'https://site1.example.org/#private',
    'https://site1.example.org/redirect/page',
    'https://site1.example.org/record.pdf',
    'https://doi.org/10.1000/article',
    'https://site1.example.org/%61ccount',
    'https://site1.example.org/private%2fnotes',
    'https://site1.example.org/api/posts',
    'https://site1.example.org/hook/da128abc9604151fd7d157371a20414a',
  ]) {
    assert.equal(comparisonUrl(unsafe), '', unsafe)
    assert.equal((await post('/compare/plan', { ...supplied, urls: [unsafe] })).status, 400)
  }
  for (const invalid of [
    { ...supplied, urls: [] },
    { ...supplied, urls: [...startPages, 'https://seventh.example.org/'] },
    { ...supplied, urls: [startPages[0], startPages[0]] },
    { ...supplied, urls: ['example.org'] },
    { ...supplied, focus: 'automatic' },
    { ...supplied, prompt: 'secret' },
    { ...supplied, paths: ['/custom'] },
  ])
    assert.equal((await post('/compare/plan', invalid)).status, 400)
  assert.equal(
    (
      await fetch(endpoint + '/compare/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(supplied),
      })
    ).status,
    403,
  )
  const session = await plan(post)
  const second = await plan(post)
  assert.equal(session.focus, 'pricing')
  assert.equal(session.review, undefined)
  assert.deepEqual(
    session.pages.map((p) => p.url),
    startPages,
  )
  assert.ok(session.pages.every((p) => p.state === 'queued'))
  const input = stepBody(session)
  assert.equal((await post('/share', { group: session.group, choices: [input.key] })).status, 410)
  for (const extra of [
    { url: 'https://site1.example.org/' },
    { headers: {} },
    { title: 'injected' },
    { focus: 'features' },
    { text: 'fake' },
    { skip: 'false' },
  ]) {
    assert.equal((await post('/compare/step', { ...input, ...extra })).status, 400)
  }
  assert.equal((await post('/compare/step', { ...input, cursor: second.cursor })).status, 409)
  assert.equal((await post('/compare/step', { ...input, key: second.pages[0].key })).status, 409)
  const next = await advancePlan(post, session, undefined, true)
  assert.equal(next.pages[0].state, 'skipped')
  assert.notEqual(next.cursor, input.cursor)
  assert.equal((await post('/compare/step', input)).status, 409)
  assert.equal((await post('/compare/step', { ...input, cursor: next.cursor })).status, 409)
  assert.equal((await post('/compare/step', { ...input, key: session.pages[1].key })).status, 409)
  assert.deepEqual(reads, [])
  assert.deepEqual(names, [])
})

test('six-site comparison follows one matching page each, keeps price context, and shares only selected excerpts in display order', async (t) => {
  const { post, api, names, reads, documents, search, advance } = await fixture(t)
  let view = await plan(post)
  for (let i = 1; i <= 6; i++) {
    documents.push(
      {
        raw:
          '<title>Company ' +
          i +
          '</title><nav><a href="/plans">Plans</a><a href="/pricing/#plans"><b>Pricing</b></a></nav>' +
          '<main><p>Unselected landing page ' +
          i +
          '</p></main>',
      },
      {
        raw:
          '<title>Site ' +
          i +
          ' pricing</title><header><a href="/prices">Another page</a></header>' +
          '<main><p>' +
          'Lots of introductory copy. '.repeat(350) +
          '</p>' +
          '<table><tr><th>Tier</th><th>Price</th></tr><tr><td>Business</td><td>AUD $' +
          i +
          ' per month, billed annually</td></tr></table>' +
          '<form>Private data</form><script>secrets</script><p>' +
          'After'.repeat(1300) +
          '</p></main>',
      },
    )
    view = await advancePlan(post, view)
    const at = (i - 1) * 2
    assert.equal(view.pages[at].state, 'read')
    assert.equal(view.pages[at + 1].parent, view.pages[at].key)
    assert.equal(view.pages[at + 1].url, startPages[i - 1] + 'pricing/')
    assert.equal(view.pages[at + 1].state, 'queued')
    view = await advancePlan(post, view)
    assert.equal(view.pages[at + 1].state, 'read')
    assert.equal(view.pages.length, 6 + i)
  }
  assert.equal(view.review?.results.length, 12)
  assert.equal(names.length, 12)
  assert.deepEqual(
    reads.map((p) => p.path),
    Array(6).fill(['/', '/pricing/']).flat(),
  )
  for (const r of reads) {
    assert.equal(r.method, 'GET')
    assert.equal(r.agent, false)
    assert.equal(r.hostname, '8.8.8.8')
    assert.equal(r.rejectUnauthorized, true)
    assert.doesNotMatch(JSON.stringify(r.headers), /cookie|authorization|private|referer|secret/i)
  }
  const another = await search()
  const otherInput = { group: another.group, choices: [another.choices[0]] }
  assert.equal((await post('/read', otherInput)).status, 429)
  const selected = view.pages.filter((p) => p.parent).map((p) => p.key)
  const input = { group: view.group, choices: [...selected].reverse() }
  assert.equal((await post('/share', { ...input, choices: [...selected, view.pages[0].key] })).status, 400)
  assert.equal((await post('/share', { ...input, choices: [selected[0], selected[0]] })).status, 400)
  assert.equal((await post('/share', { ...input, sources: [] })).status, 400)
  const { token } = await (await post('/share', input)).json()
  const reading = api.consumeResearch(token)
  assert.ok(reading)
  const pages = [reading, ...reading.sources!]
  assert.equal(pages.length, 6)
  for (const [i, source] of pages.entries()) {
    assert.equal(source.url, startPages[i] + 'pricing/')
    assert.ok(
      source.text.includes('Business\nAUD $' + (i + 1) + ' per month, billed annually'),
      source.text.slice(0, 1200),
    )
    assert.ok(source.text.length <= 3200)
  }
  assert.doesNotMatch(JSON.stringify(reading), /Unselected|Private data|secrets|group|cursor|parent/)
  assert.equal(api.consumeResearch(token), undefined)
  advance(60_001)
  assert.equal((await post('/read', otherInput)).status, 200)
})

test('untrusted links can never expand comparison scope beyond an approved origin, path and depth', async (t) => {
  const { post, documents, reads, names } = await fixture(t)
  for (const [focus, links, target] of [
    [
      'pricing',
      '<a href="//evil.example.com/pricing">Pricing</a><a href="/features">Price</a><a href="/pricing?x=1">Price</a><a href="/plans" download>Plans</a>',
      '',
    ],
    [
      'pricing',
      '<a href="/pricing" rel="nofollow">Pricing</a><a href="/plans" onclick="click()">Plans</a><a href="/prices">Sign in</a><form><a href="/pricing">Plans</a></form>',
      '',
    ],
    [
      'pricing',
      '<div hidden><a href="/pricing">Pricing</a></div><script>"<a href=\\"/pricing\\">"</script><a href="https://cdn.site1.example.org/pricing">Plans</a>',
      '',
    ],
    ['listed', '<a href="/pricing">Pricing</a>', ''],
    [
      'features',
      '<nav><a href="/pricing">Pricing</a></nav><footer><a href="/product">Product</a></footer>',
      '/product',
    ],
    ['about', '<a href="https://site1.example.org/company">Our company</a><a href="/about">About</a>', '/about'],
  ]) {
    documents.push({ raw: '<main>Product overview</main>' + links })
    let view = await advancePlan(post, await plan(post, [startPages[0]], focus))
    if (target) {
      assert.equal(view.pages[1].url, 'https://site1.example.org' + target)
      documents.push({ raw: '<a href="/platform">Other</a><p>Details</p>' })
      view = await advancePlan(post, view)
    }
    assert.equal(view.pages.length, target ? 2 : 1)
    assert.equal(view.review?.results.length, target ? 2 : 1)
  }
  assert.ok(names.every((host) => host === 'site1.example.org.'))
  assert.deepEqual(
    reads.map((p) => p.path),
    ['/', '/', '/', '/', '/', '/product', '/', '/about'],
  )
})

test('navigation-only homepages can supply the approved hop, never an excerpt', async (t) => {
  const { post, api, documents, reads } = await fixture(t)
  documents.push(
    { raw: '<title>Acacia</title><nav><a href="/pricing">Prices</a></nav><main><script>load()</script></main>' },
    { raw: '<title>Acacia plans</title><p>Standard is AUD $42 a month.</p>' },
  )
  let view = await advancePlan(post, await plan(post, [startPages[0]], 'pricing'))
  assert.equal(view.pages[0].state, 'failed')
  assert.match(view.pages[0].note!, /No readable excerpt/)
  assert.equal(view.pages[0].sample, undefined)
  assert.equal(view.pages[1].url, startPages[0] + 'pricing')
  view = await advancePlan(post, view)
  assert.equal(view.pages[1].sample, 'Standard is AUD $42 a month.')
  assert.deepEqual(
    reads.map((r) => r.path),
    ['/', '/pricing'],
  )
  const select = (index: number) => post('/share', { group: view.group, choices: [view.pages[index].key] })
  assert.equal((await select(0)).status, 400)
  const { token } = await (await select(1)).json()
  assert.equal(api.consumeResearch(token)?.text, 'Standard is AUD $42 a month.')
})

test('manual ordering, skip, mixed DNS and independent failures produce useful partial evidence', async (t) => {
  const { post, reads, names, documents, controls, api } = await fixture(t)
  let view = await plan(post)
  controls.lookup = async () => (names.at(-1) === 'site3.example.org.' ? [...ok, { address: '127.0.0.1' }] : ok)
  documents.push(
    { raw: '<p>Fourth website</p>' },
    { status: 302, headers: { location: 'https://elsewhere.example.com/' } },
    { raw: '<p>First website</p>' },
  )
  const [one, two, three, four, five, six] = view.pages
  view = await advancePlan(post, view, four.key)
  view = await advancePlan(post, view, five.key, true)
  view = await advancePlan(post, view, three.key)
  view = await advancePlan(post, view, two.key)
  view = await advancePlan(post, view, one.key)
  const body = { group: view.group }
  view = await (await post('/compare/stop', body)).json()
  assert.deepEqual(
    view.pages.map((p) => p.state),
    ['read', 'failed', 'failed', 'read', 'skipped', 'skipped'],
  )
  assert.deepEqual(
    reads.map((r) => r.servername),
    ['site4.example.org', 'site2.example.org', 'site1.example.org'],
  )
  assert.equal(view.review?.results.length, 4)
  assert.match(view.review!.results[1].error!, /redirect/i)
  assert.deepEqual(await (await post('/compare/stop', body)).json(), view)
  assert.equal((await post('/compare/step', stepBody(view, six.key))).status, 410)
  for (const key of [two.key, three.key, five.key, six.key]) {
    assert.equal((await post('/share', { ...body, choices: [key] })).status, 400)
  }
  const { token } = await (await post('/share', { ...body, choices: [four.key, one.key] })).json()
  const reading = api.consumeResearch(token)
  assert.equal(reading?.text, 'First website')
  assert.equal(reading.sources?.[0].text, 'Fourth website')
})

for (const method of ['stop', 'cancel', 'disconnect', 'reset', 'expire'])
  test(
    'comparison ' + method + ' aborts the active read, stops queued work, and prevents stale replays',
    async (t) => {
      const { post, api, reads, controls, search, advance } = await fixture(t)
      const view = await advancePlan(post, await plan(post, startPages, 'listed'))
      const first = view.pages[0]
      const group = view.group
      const started = Promise.withResolvers<void>()
      const ended = Promise.withResolvers<void>()
      controls.wait = async (options) => {
        started.resolve()
        await new Promise<void>((resolve) =>
          options.signal?.addEventListener('abort', () => {
            resolve()
            ended.resolve()
          }),
        )
      }
      const control = new AbortController()
      const run = post('/compare/step', stepBody(view), control.signal)
      await started.promise
      assert.equal((await post('/compare/step', stepBody(view))).status, 409)
      const other = await search()
      assert.equal((await post('/read', { group: other.group, choices: other.choices.slice(0, 1) })).status, 429)
      if (method === 'disconnect') {
        control.abort()
        await assert.rejects(run, /aborted/i)
      } else {
        if (method === 'reset') api.clearResearch()
        if (method === 'expire') {
          advance(300_001)
          assert.equal((await post('/compare/step', stepBody(view))).status, 410)
        }
        if (method === 'cancel') assert.equal((await post('/cancel', { group })).status, 204)
        if (method === 'stop') {
          const stopped = (await (await post('/compare/stop', { group })).json()) as ComparisonView
          assert.deepEqual(
            stopped.review?.results.map((p) => p.key),
            [first.key],
          )
          assert.equal(stopped.pages.filter((p) => p.state === 'skipped').length, 5)
        }
        assert.equal((await run).status, 410)
      }
      await ended.promise
      assert.equal((await post('/compare/step', stepBody(view))).status, 410)
      assert.equal((await post('/share', { group, choices: [first.key] })).status, method === 'stop' ? 200 : 410)
      assert.equal(reads.length, 2)
    },
  )
