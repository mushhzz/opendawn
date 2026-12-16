import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import type { IncomingMessage } from 'node:http'
import https, { type RequestOptions } from 'node:https'
import { Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import type { Route } from 'playwright'
import { readStaticFile } from '../server/browser/link.ts'
import { ReviewedPage } from '../server/browser/reviewed-page.ts'

const host = 'https://public.example.org'
function fixture(t: TestContext) {
  const paths: string[] = []
  const names: string[] = []
  t.mock.method(dns, 'lookup', async (name: string) => {
    names.push(name)
    assert.equal(name, 'public.example.org.')
    return [{ address: '8.8.8.8' }]
  })
  t.mock.method(https, 'get', (options: RequestOptions, send: (value: IncomingMessage) => void) => {
    const path = String(options.path)
    paths.push(path)
    assert.equal(options.hostname, '8.8.8.8')
    assert.equal(options.servername, 'public.example.org')
    assert.equal(options.method, 'GET')
    assert.equal(options.rejectUnauthorized, true)
    assert.doesNotMatch(JSON.stringify(options.headers), /cookie|authorization|referer/i)
    const kind =
      path === '/' || path === '/wrong.js' ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'text/javascript'
    const bytes = path.startsWith('/large') ? Buffer.alloc(2 * 1024 * 1024) : Buffer.from('sample')
    send(
      Object.assign(Readable.from([bytes]), {
        statusCode: path === '/moved.js' ? 307 : 200,
        headers: { 'content-type': kind, 'set-cookie': 'personal=1', location: 'https://other.example.org/' },
      }) as unknown as IncomingMessage,
    )
    return new EventEmitter()
  })
  const review = new ReviewedPage(host + '/', new AbortController().signal, () => {})
  t.after(() => review.freeze())
  const route = async (path: string, kind = 'script', method = 'GET', subframe = false) => {
    let result = 'pending'
    await review.route({
      request: () => ({
        url: () => host + path,
        method: () => method,
        resourceType: () => kind,
        isNavigationRequest: () => kind === 'document',
        frame: () => ({ parentFrame: () => (subframe ? {} : null) }),
      }),
      abort: async () => {
        result = 'blocked'
      },
      fulfill: async ({ headers }: { headers: Record<string, string> }) => {
        assert.doesNotMatch(JSON.stringify(headers), /personal|location|cookie/i)
        assert.match(headers['Content-Security-Policy'], /form-action 'none'/)
        assert.match(headers['Content-Security-Policy'], /connect-src 'none'/)
        result = 'served'
      },
    } as unknown as Route)
    return result
  }
  return { paths, names, review, route }
}

test('guided page assets reject alternate origins, queries, actions, redirects and wrong response types', async (t) => {
  const { names, paths } = fixture(t)
  const read = (url: string) => readStaticFile(host, url, 'script', new AbortController().signal, () => {})
  for (const url of [
    'https://other.example.org/app.js',
    'http://public.example.org/app.js',
    'https://user@public.example.org/app.js',
    host + '/app.js?key=1',
    host + '/app.js#top',
    host + '/account/app.js',
    host + '/delete.js',
    host + '/track.js',
    host + '/asset.css',
    host + '/script.js/download',
  ])
    await assert.rejects(read(url))
  assert.deepEqual(names, [])
  await assert.rejects(read(host + '/moved.js'), /redirect/)
  await assert.rejects(read(host + '/wrong.js'))
  assert.deepEqual(paths, ['/moved.js', '/wrong.js'])
})

test('guided rendering serves a single approved document, caps static resources and closes all network access after rendering', async (t) => {
  const { review, paths, route } = fixture(t)
  await review.load()
  assert.equal(await route('/app.js'), 'blocked')
  assert.equal(await route('/other', 'document'), 'blocked')
  assert.equal(await route('/', 'document', 'GET', true), 'blocked')
  assert.equal(await route('/', 'document', 'POST'), 'blocked')
  assert.equal(await route('/', 'document'), 'served')
  assert.equal(await route('/', 'document'), 'blocked')
  for (const kind of ['xhr', 'fetch', 'image', 'media', 'ping', 'font'])
    assert.equal(await route('/app.js', kind), 'blocked')
  assert.equal(await route('/app.js', 'script', 'POST'), 'blocked')
  assert.equal(await route('/style.css', 'stylesheet'), 'served')
  for (let i = 0; i < 15; i++) assert.equal(await route('/script' + i + '.js'), 'served')
  assert.equal(await route('/script0.js'), 'served')
  assert.equal(await route('/later.js'), 'blocked')
  assert.equal(paths.length, 17)
  review.freeze()
  assert.equal(await route('/script0.js'), 'blocked')
  assert.equal(await route('/', 'document'), 'blocked')
  assert.equal(paths.length, 17)
})

test('the entire guided rendering has a shared byte limit, including scripts', async (t) => {
  const { review, paths, route } = fixture(t)
  await review.load()
  assert.equal(await route('/', 'document'), 'served')
  for (let i = 0; i < 3; i++) assert.equal(await route('/large' + i + '.js'), 'served')
  await assert.rejects(route('/large4.js'), /limit/)
  assert.equal(await route('/app.js'), 'blocked')
  assert.equal(paths.length, 5)
})
