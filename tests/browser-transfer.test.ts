import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import dns from 'node:dns/promises'
import { once } from 'node:events'
import https from 'node:https'
import test, { type TestContext } from 'node:test'
import express from 'express'
import { searchRouter } from '../server/browser/search.ts'
import {
  parseTabFile,
  tabEvidence,
  tabFormat,
  tabProblem,
  tabSite,
  type TabReview,
  type TabSelection,
} from '../shared/browser-transfer.ts'

const sample: TabSelection = {
  format: tabFormat,
  title: 'Fictional studio',
  url: 'https://studio.example.org/',
  text: 'New catalog.\nSample copy.',
  labels: ['Portfolio', 'Release notes'],
}
const reviewer = { provider: 'codex', model: 'fictional-review' }
const helper = { provider: 'claude', model: 'fictional-helper' }

test('a tab transfer keeps only a canonical public site, with no location history or document selectors', () => {
  assert.equal(tabSite('HTTPS://Studio.example.org/finance/team?token=removed#slide:~:text=secret'), sample.url)
  assert.equal(tabSite('http://example.org:80/abc?user=1'), 'http://example.org/')
  for (const url of [
    'file:///tmp/card.txt',
    'chrome://history',
    'data:text/plain,data',
    'ftp://example.org',
    'example.org',
    'http://127.1',
    'https://[::1]/',
    'http://localhost/',
    'http://staff.localhost.com/',
    'http://staff.internal/',
    'http://staff.local/',
    'http://staff.localdomain/',
    'http://staff.corp/',
    'http://server.lan/',
    'http://127.0.0.1.nip.io',
    'http://localhost.localdomain',
    'http://localhost.direct/',
    'https://abcdabcdabcdabcdabcdabcdabcd.example.org',
    'https://example.org:1234',
    'https://name:password@example.org/',
    'https://example.org\\@other.org/',
    'https://exam\tple.org',
  ])
    assert.equal(tabSite(url), '', url)
  for (const url of [
    sample.url + 'index',
    sample.url + '?q=1',
    sample.url + '#citation',
    sample.url + '#section:~:text=private',
    sample.url.toUpperCase(),
    sample.url.slice(0, -1),
  ])
    assert.ok(tabProblem({ ...sample, url }), url)
})

test('selection parsing limits all fields and strips no unexpected payload silently', () => {
  assert.deepEqual(parseTabFile(JSON.stringify(sample)), sample)
  for (const bad of ['not json', '{}', '[]', 'null', ' '.repeat(25000), '€'.repeat(9000)])
    assert.throws(() => parseTabFile(bad))
  for (const change of [
    { format: 'v2' },
    { url: 77 },
    { password: 'fake' },
    { title: 'x'.repeat(101) },
    { title: 'Title\nwithbreak' },
    { title: 'user@example.org' },
    { text: '' },
    { text: 'x'.repeat(2601) },
    { text: 'too much\u200binvisible' },
    { text: '\u202eiframe' },
    { text: '\udc12' },
    { text: 'session=fictional' },
    { text: 'abc?auth=anything' },
    { text: 'Authorization: bearer something' },
    { text: 'api-key: ttt' },
    { text: '1234 5678 0000 1111' },
    { text: 'read https://example.org' },
    { text: '#:~:text=secret' },
    { labels: {} },
    { labels: ['first', 'first'] },
    { labels: ['https://example.org'] },
    { labels: [{ label: 'A', href: 'https://site.example' }] },
    { labels: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] },
    { labels: ['hello '.repeat(12)] },
  ])
    assert.throws(() => parseTabFile(JSON.stringify({ ...sample, ...change })), JSON.stringify(change))
  const full = {
    ...sample,
    text: 'copy '.repeat(519) + 'abcde',
    labels: Array.from({ length: 6 }, (_, i) => String(i) + ' text'.repeat(13) + ' end'),
  }
  assert.equal(tabProblem(full), '')
  assert.ok(tabEvidence(full, full.labels).length <= 3200)
})

async function fixture(t: TestContext) {
  const router = searchRouter()
  const server = express().use(express.json(), router).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    router.clearResearch()
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  const lookup = t.mock.method(dns, 'lookup', () => {
    throw new Error('Unexpected DNS')
  })
  const remote = t.mock.method(https, 'get', () => {
    throw new Error('Unexpected site fetch')
  })
  t.after(() => {
    assert.equal(lookup.mock.callCount(), 0)
    assert.equal(remote.mock.callCount(), 0)
  })
  async function post<T = unknown>(path: string, body: unknown, status = 200, opendawn = true): Promise<T> {
    const response = await fetch(origin + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-opendawn': opendawn ? '1' : '0' },
      body: JSON.stringify(body),
    })
    assert.equal(response.status, status, path)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return status === 204 ? (undefined as T) : ((await response.json()) as T)
  }
  const review = () => post<TabReview>('/tab/review', sample)
  return { post, review, consume: router.consumeResearch }
}

test('only a previewed tab and its chosen labels can be approved, once', async (t) => {
  const { post, review, consume } = await fixture(t)
  await post('/tab/review', sample, 403, false)
  await post('/tab/review', { ...sample, url: sample.url + '?token=bad' }, 400)
  await post('/tab/review', { ...sample, html: '<form></form>' }, 400)
  const { group, source, labels } = await review()
  assert.deepEqual(source, { url: sample.url, title: 'Shared tab selection · ' + sample.title, text: sample.text })
  assert.deepEqual(
    labels.map((entry) => entry.label),
    sample.labels,
  )
  const approved = { group, labels: [labels[1].key], consent: 'local', recipients: [] }
  assert.equal(consume(group), undefined)
  for (const change of [
    { url: 'https://other.example.org/' },
    { title: 'Another tab' },
    { source },
    { text: 'a substitute' },
    { labels: [randomUUID()] },
    { labels: [labels[0].key, labels[0].key] },
    { labels: ['Portfolio'] },
    { consent: 'online' },
    { consent: 'always' },
    { recipients: [reviewer] },
    { recipients: [reviewer, reviewer], consent: 'online' },
    { recipients: [{ ...reviewer, model: '--bad' }], consent: 'online' },
    { recipients: [{ ...reviewer, provider: 'ollama' }], consent: 'online' },
  ])
    await post('/tab/share', { ...approved, ...change }, 400)
  await post('/tab/share', { ...approved, group: randomUUID() }, 410)
  for (const other of ['/read', '/share']) await post(other, { group, choices: approved.labels }, 410)
  const { token } = await post<{ token: string }>('/tab/share', approved)
  await post('/tab/share', approved, 410)
  assert.deepEqual(consume(token), {
    ...source,
    text: source.text + '\n\nVisible link labels\n• Release notes',
    links: [],
    tabConsent: 'local',
    tabRecipients: [],
  })
  assert.equal(consume(token), undefined)
})

test('tab approval records the exact hosted recipients, expires and can be cancelled', async (t) => {
  const { post, review, consume } = await fixture(t)
  const approve = (group: string, status = 200) =>
    post<{ token: string }>(
      '/tab/share',
      { group, labels: [], consent: 'online', recipients: [reviewer, helper] },
      status,
    )
  const first = await review()
  const { token } = await approve(first.group)
  assert.deepEqual(consume(token), {
    ...first.source,
    links: [],
    tabConsent: 'online',
    tabRecipients: [reviewer, helper],
  })
  const cancelled = await review()
  await post('/cancel', { group: cancelled.group }, 204)
  await approve(cancelled.group, 410)
  const pending = await review()
  const stale = await approve((await review()).group)
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now + 61_000)
  assert.equal(consume(stale.token), undefined)
  clock.mock.mockImplementation(() => pending.expiresAt + 1)
  await approve(pending.group, 410)
})
