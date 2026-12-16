import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { EventEmitter, once } from 'node:events'
import { existsSync } from 'node:fs'
import { request, type IncomingMessage } from 'node:http'
import https, { type RequestOptions } from 'node:https'
import { Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import express from 'express'
import { chromium, webkit, type LaunchOptions, type BrowserContextOptions, type Page } from 'playwright'
import { LocalBrowser } from '../server/browser/index.ts'
import { BrowserNetwork, isPublicAddress } from '../server/browser/network.ts'
import { readDocument, researchAddress } from '../server/browser/link.ts'
import { inputSchema, publicPageAddress } from '../server/browser/page.ts'
import {
  normalizeBrowserUrl,
  type BrowserLinks,
  type BrowserReview,
  type BrowserView,
  type BrowserSuggestion,
} from '../shared/browser.ts'

test('browser proposals canonicalize ordinary sites and reject unsafe destinations', () => {
  assert.equal(normalizeBrowserUrl('Example.COM'), 'https://example.com/')
  assert.equal(normalizeBrowserUrl('https://example.com.:443/first/../a?q=s#b'), 'https://example.com/a?q=s#b')
  assert.equal(publicPageAddress('https://example.com/a?q=s#b'), 'https://example.com/a')
  for (const url of [
    'localhost',
    'http://127.0.0.1',
    'http://[::1]/',
    'http://dashboard.local',
    'https://opendawn.localhost',
    'https://example.org:9000/',
    'https://user:password@example.org',
    'http://0x7f000001/',
    'data:text/html,hi',
    'file:///tmp',
    'javascript:void(0)',
    'chrome://settings',
    'https://example.org/\n',
    'https://example.org/' + 'a'.repeat(4096),
  ])
    assert.throws(() => normalizeBrowserUrl(url), /public/, url)
})

test('browser egress accepts global destinations and rejects private, mapped, special-use and documentation addresses', () => {
  for (const address of ['8.8.8.8', '2606:4700:4700::1111']) assert.equal(isPublicAddress(address), true, address)
  for (const address of [
    '',
    'not an ip',
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '100.64.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '192.0.2.1',
    '198.18.0.1',
    '203.0.113.3',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:192.168.10.10',
    '64:ff9b::1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    '2001:db8::1',
    '2002::1',
    '3fff::1',
  ])
    assert.equal(isPublicAddress(address), false, address)
})

test('browser gateway requires its private token and rejects non-public HTTP and TLS targets', async (t) => {
  const network = new BrowserNetwork()
  t.after(() => network.close())
  const { server, username, password } = await network.start()
  const proxy = new URL(server)
  const auth = 'Basic ' + Buffer.from(username + ':' + password).toString('base64')
  function probe(method: string, path: string, authenticated = false) {
    return new Promise<number | undefined>((resolve, reject) => {
      const req = request(
        {
          host: proxy.hostname,
          port: proxy.port,
          method,
          path,
          agent: false,
          headers: authenticated ? { 'Proxy-Authorization': auth } : {},
        },
        (res) => {
          res.resume()
          resolve(res.statusCode)
        },
      )
      req.once('connect', (res, socket) => {
        socket.destroy()
        resolve(res.statusCode)
      })
      req.once('error', reject)
      req.end()
    })
  }
  assert.equal(await probe('GET', 'http://example.org/'), 407)
  assert.equal(await probe('CONNECT', 'example.org:443'), 407)
  assert.equal(await probe('GET', 'http://127.0.0.1/', true), 403)
  assert.equal(await probe('CONNECT', '127.0.0.1:443', true), 403)
  assert.equal(await probe('CONNECT', 'example.org:5000', true), 403)
  assert.equal(await probe('POST', 'http://example.org/', true), 403)
})

test('browser controls accept bounded, enumerated input instead of free-form commands', () => {
  for (const bad of [
    { kind: 'key', key: 'ControlOrMeta+v' },
    { kind: 'type', text: 'x'.repeat(4097) },
    { kind: 'click', x: -1, y: 1 },
    { kind: 'click', x: 1024, y: 20 },
    { kind: 'drag', x: 30, y: 10, toX: 1024, toY: 5 },
    { kind: 'scroll', x: 2, y: 5, dx: 0, dy: 500000 },
    { kind: 'script' },
    { kind: 'download' },
    { kind: 'upload' },
  ])
    assert.equal(inputSchema.safeParse(bad).success, false)
  assert.equal(inputSchema.safeParse({ kind: 'key', key: 'Shift+Tab' }).success, true)
})

const origin = 'https://fixture.opendawn.example.org'
const docs = 'https://library.opendawn.example.org'
const shelf =
  '<title>Reference shelf</title><h1>Research reading list</h1>' +
  '<a href="/first#heading">Release notes</a>' +
  '<a href="/first">Duplicate</a>' +
  '<a href="' +
  docs +
  '/paper.txt">Companion paper</a>' +
  '<a href="/moved">Moved article</a>' +
  '<a href="/long">Long article</a>' +
  '<a href="/wait">Slow article</a>' +
  '<a href="/' +
  'narrow-'.repeat(25) +
  'page">Long address</a>' +
  '<a href="/notes">Field notes</a><a href="/atlas">Atlas</a><a href="/faq">Questions</a>' +
  '<a href="/query?auth=private">Sign-in URL</a>' +
  '<a href="/attachment" download>File</a>' +
  '<a href="/account">Profile</a>' +
  '<a style="display:none" href="/concealed">Concealed link</a>' +
  '<form><a href="/submit-form">Submit form</a></form>' +
  '<a href="/shelf#anchor">Self</a>'

/** Stub the application-owned DNS/TLS boundary only. Keep the real isolated
 * renderer so scripts, embedded requests and form-value handling are tested. */
function linkedSites(t: TestContext) {
  const requests: RequestOptions[] = []
  let started!: () => void
  const waiting = new Promise<void>((resolve) => {
    started = resolve
  })
  t.mock.method(dns, 'lookup', async (name: string) => {
    if (name === 'private.opendawn.example.org.') return [{ address: '10.1.2.3' }]
    if (name === 'mixed.opendawn.example.org.') return [{ address: '8.8.8.8' }, { address: '::1' }]
    if (name !== 'library.opendawn.example.org.' && name !== 'fixture.opendawn.example.org.')
      throw new Error('Unexpected DNS query in an offline test.')
    return [{ address: '8.8.8.8' }]
  })
  t.mock.method(https, 'get', (options: RequestOptions, deliver: (value: IncomingMessage) => void) => {
    requests.push(options)
    const request = new EventEmitter()
    if (options.path === '/wait') {
      options.signal?.addEventListener('abort', () => request.emit('error', new Error('aborted')), { once: true })
      started()
      return request
    }
    const headers: Record<string, string> = { 'content-type': 'text/html', 'set-cookie': 'session=discarded' }
    let body =
      '<title>First report</title><p>Publishers recorded 42 releases.</p>' +
      '<input value="secret-a"><textarea>secret-b</textarea><p hidden>secret-c</p>' +
      '<script>document.body.innerText="secret-d"</script><img src="/pixel.png"><iframe src="/frame"></iframe>' +
      '<p style="display:none">secret-e</p>'
    let statusCode = 200
    switch (options.path) {
      case '/blank':
        body = '<title>Only a title</title><main></main>'
        break
      case '/pricing':
        body =
          '<title>Public prices</title><main id="app"></main><link href="/style.css" rel="stylesheet"><script src="/app.js"></script>' +
          '<script src="https://other.example.org/foreign.js"></script><script src="/login.js"></script>' +
          '<script src="/script.js?secret=1"></script><script>fetch("/write",{method:"POST"}).catch(()=>{});</script>' +
          '<img src="/pixel.png"><iframe src="/frame"></iframe>'
        break
      case '/style.css':
        headers['content-type'] = 'text/css'
        body = 'body { color: #15331d; background: #f1ffef }'
        break
      case '/app.js':
        headers['content-type'] = 'text/javascript'
        body =
          'document.querySelector("main").innerHTML=\'<h1>Studio plans</h1><p>Business is AUD $26 a month.</p><a href="/first">Release notes</a>\''
        break
      case '/moved':
        statusCode = 302
        headers.location = 'https://private.opendawn.example.org/other'
        break
      case '/paper.txt':
        headers['content-type'] = 'text/plain; charset=UTF-8'
        body = 'The accompanying report counted 14 surveys.'
        break
      case '/long':
        body = '<title>' + 'long'.repeat(65) + '</title><p>' + 'a'.repeat(8000) + '</p>'
        break
      case '/huge':
        body = 'b'.repeat(2 * 1024 * 1024 + 1)
        break
      case '/compressed':
        headers['content-encoding'] = 'gzip'
        break
      case '/attachment':
        headers['content-disposition'] = 'attachment'
        break
      case '/binary':
        headers['content-type'] = 'application/octet-stream'
        break
    }
    const result = Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers })
    queueMicrotask(() => deliver(result as unknown as IncomingMessage))
    return request
  })
  return { requests, waiting }
}

const fixture = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Team handbook</title>
<style>
body{font:16px system-ui;margin:0;padding:0 20px 800px}button,input{display:block;width:230px;height:42px;margin:8px 0}
</style>
<button onclick="document.querySelector('h1').textContent='Selection complete'">Select item</button>
<input aria-label="Private text" type="password">
<h1>Working together</h1>
<p>Handbook revision two</p>
<a href="/second?auth=secret#page">Next page</a>
<a href="http://127.0.0.1/">Unlisted</a>
<div style="display:none">secret-a</div>
<textarea>secret-b</textarea>
<div contenteditable="true">secret-c</div>
<div role="textbox">secret-d</div>
<div aria-hidden="true">secret-e</div>`

/** Real Chromium and router. Only the two public-site responses are substituted. */
async function fixtureApp(t: TestContext, guide?: string) {
  const launch = chromium.launch.bind(chromium)
  let fixturePage: Page | undefined
  const afterApproval: Page[] = []
  let slowStarted!: () => void
  const waiting = new Promise<void>((resolve) => {
    slowStarted = resolve
  })
  t.mock.method(chromium, 'launch', async (options: LaunchOptions) => {
    assert.equal(options.chromiumSandbox, true)
    assert.equal(options.proxy?.bypass, '<-loopback>')
    const browser = await launch(options)
    const createContext = browser.newContext.bind(browser)
    t.mock.method(browser, 'newContext', async (options: BrowserContextOptions) => {
      const context = await createContext(options)
      if (options.offline) {
        if (guide && options.javaScriptEnabled !== false) context.on('page', (page) => afterApproval.push(page))
        else assert.equal(options.javaScriptEnabled, false)
        assert.equal(options.acceptDownloads, false)
        assert.equal(options.serviceWorkers, 'block')
        return context
      }
      const createPage = context.newPage.bind(context)
      t.mock.method(context, 'newPage', async () => {
        const page = await createPage()
        fixturePage = page
        await page.route(origin + '/**', async (route) => {
          const path = new URL(route.request().url()).pathname
          if (path === '/slow') {
            slowStarted()
            await new Promise<void>((resolve) => page.once('close', () => resolve()))
            return
          }
          await route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body:
              path === '/guide' && guide
                ? guide
                : path === '/second'
                  ? '<title>Second page</title><p>Other content</p>'
                  : path === '/shelf'
                    ? shelf
                    : fixture,
          })
        })
        return page
      })
      return context
    })
    return browser
  })
  const browser = new LocalBrowser()
  const app = express()
  app.use(express.json({ limit: '32kb' }))
  app.use('/api/browser', browser.router)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await browser.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = 'http://127.0.0.1:' + address.port
  const get = async (path = 'view') => {
    const response = await fetch(base + '/api/browser/' + path)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return (await response.json()) as BrowserView
  }
  const post = (path: string, id: string, action?: unknown, header = true) =>
    fetch(base + '/api/browser/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(header && { 'X-OpenDawn': '1' }) },
      body: JSON.stringify({ id, action }),
    })
  return {
    browser,
    app,
    base,
    get,
    post,
    launch,
    afterApproval,
    waiting,
    page() {
      assert.ok(fixturePage)
      return fixturePage
    },
  }
}

const chromiumTest = {
  timeout: 45_000,
  skip: process.getuid?.() === 0 ? 'Sandboxed Chromium requires a non-root account.' : false,
}

test(
  'browser requires manual ownership, hides private frames, supports interaction, and disposes sessions',
  chromiumTest,
  async (t) => {
    const { browser, get, post, page } = await fixtureApp(t)
    assert.equal((await get()).mode, 'closed')
    await assert.rejects(browser.read(), /No page/)
    await assert.rejects(browser.openApproved('http://localhost/'), /public/)
    const reading = await browser.openApproved(origin + '/?token=secret#private')
    assert.equal(reading.title, 'Team handbook')
    assert.equal(reading.url, origin + '/')
    assert.match(reading.text, /Handbook revision two/)
    assert.doesNotMatch(JSON.stringify(reading), /secret|private/i)
    assert.deepEqual(reading.links, [{ text: 'Next page', url: origin + '/second' }])

    const view = await get()
    assert.equal(view.mode, 'assistant')
    assert.equal(view.phone, true)
    assert.ok(view.sessionId)
    await assert.rejects(browser.read('stale-session'), /session has ended/)
    assert.deepEqual(await browser.read(view.sessionId), reading)
    assert.match(view.frame ?? '', /^\/9j/)
    const preview = 'preview?session=' + view.sessionId
    assert.ok((await get(preview)).frame)
    assert.equal((await get('preview?session=stale')).frame, undefined)
    assert.equal((await get('view?session=stale')).frame, undefined)
    assert.equal((await post('input', view.id, { kind: 'type', text: 'private' })).status, 409)
    assert.equal((await post('take', view.id, undefined, false)).status, 403)
    assert.equal((await post('take', view.id)).status, 200)
    const manual = await get()
    assert.equal(manual.mode, 'manual')
    assert.notEqual(manual.id, view.id)
    assert.equal(manual.sessionId, view.sessionId)
    assert.equal((await get(preview)).frame, undefined)
    assert.equal((await get('status')).url, '')
    assert.equal((await get('status')).title, '')
    assert.equal((await post('close', view.id)).status, 409)
    await assert.rejects(browser.read(), /No page/)
    await assert.rejects(browser.openApproved(origin), /Hand back/)
    const send = async (action: unknown, expected = 200) => {
      const response = await post('input', manual.id, action)
      assert.equal(response.status, expected, await response.text())
    }
    await send({ kind: 'script' }, 400)
    await send({ kind: 'click', x: 900, y: 35 }, 400)
    await send({ kind: 'navigate', url: 'file:///tmp/not-public' }, 400)
    await send({ kind: 'viewport', phone: false })
    assert.equal((await get()).phone, false)
    await send({ kind: 'navigate', url: origin + '/second' })
    assert.equal((await get()).title, 'Second page')
    assert.ok((await get()).back)
    await send({ kind: 'back' })
    assert.ok((await get()).forward)
    await send({ kind: 'forward' })
    await send({ kind: 'back' })
    await send({ kind: 'reload' })
    await send({ kind: 'move', x: 60, y: 25 })
    await send({ kind: 'click', x: 60, y: 25 })
    await send({ kind: 'key', key: 'Tab' })
    await send({ kind: 'type', text: 'private input' })
    assert.equal(await page().locator('input').inputValue(), 'private input')
    await send({ kind: 'scroll', x: 60, y: 100, dx: 0, dy: 400 })
    await page().waitForFunction(() => window.scrollY > 0)
    assert.equal((await get(preview)).frame, undefined)
    const handed = await (await post('hand-back', manual.id)).json()
    assert.match(handed.reading.text, /Selection complete/)
    assert.doesNotMatch(JSON.stringify(handed), /private|secret/i)
    assert.deepEqual(handed.reading, await browser.read())
    assert.equal((await post('input', manual.id, { kind: 'key', key: 'Enter' })).status, 409)
    const restored = await get()
    assert.equal(restored.mode, 'assistant')
    assert.equal((await post('close', restored.id)).status, 200)
    assert.equal((await get()).mode, 'closed')
    assert.equal(page().isClosed(), true)
    await assert.rejects(browser.read(), /No page/)
  },
)

test('browser supports cancellation and prevents overlapping launches', chromiumTest, async (t) => {
  const { browser, waiting } = await fixtureApp(t)
  await assert.rejects(browser.openApproved(origin, AbortSignal.abort()), { name: 'AbortError' })
  const controller = new AbortController()
  const opening = browser.openApproved(origin + '/slow', controller.signal)
  assert.equal(browser.status().mode, 'loading')
  await assert.rejects(browser.openApproved(origin), /loading/)
  await waiting
  controller.abort()
  await assert.rejects(opening, { name: 'AbortError' })
  assert.equal(browser.status().mode, 'closed')
})

// Exercise the real React panel and API together using an in-memory Vite build.
// Neither the site fixture nor the rendered frame needs an internet connection.
async function mountPanel(app: express.Express, sessionId: string) {
  const { build } = await import('vite')
  const entry = 'virtual:browser-panel-fixture'
  const result = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: { write: false, minify: false, rolldownOptions: { input: entry } },
    plugins: [
      {
        name: 'opendawn-browser-test',
        resolveId(id) {
          if (id === entry) return entry
        },
        load(id) {
          if (id !== entry) return
          return `
          import {createElement as el, StrictMode, useState} from 'react'
          import {createRoot} from 'react-dom/client'
          import {BrowserPanel,BrowserCard} from '/src/browser/BrowserPanel.tsx'
          function Harness(){
            const [view,open] = useState(null)
            const [reading,handed] = useState(null)
            const sessionId = ${JSON.stringify(sessionId)}
            if (view === null) return el('main',{},el(BrowserCard,{
              title:'Team handbook',url:'${origin}',onOpen:open,sessionId,sources:reading?.sources
            }),el('output',{},reading?.text))
            return el(BrowserPanel,{sessionId,step:'Review the team handbook',autoTake:view,
              onClose:()=>open(null), onHandBack:result=>{handed(result);open(null)}})
          }
          createRoot(document.getElementById('mounted')).render(el(StrictMode,{},el(Harness)))
        `
        },
      },
    ],
  })
  if (!('output' in result)) throw new Error('Browser test fixture did not build.')
  const js = result.output.find((file) => file.type === 'chunk' && file.isEntry)
  const css = result.output.find((file) => file.type === 'asset' && file.fileName.endsWith('.css'))
  assert.ok(js?.type === 'chunk' && css?.type === 'asset')
  app.get('/ui.js', (_req, res) => {
    res.type('js').send(js.code)
  })
  app.get('/', (_req, res) => {
    res.type('html').send(`
    <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>
      *{box-sizing:border-box}
      body{background:#0b0b0b;font-family:Arial,sans-serif;margin:0;color:#fafaf7}
      #mounted{height:100dvh;--ink:#fafaf7;--bg:#0b0b0b;--panel:#151515;--line:#303030;
        --hover:#252525;--muted:#c3c2bf;--accent:#d97757;--danger:#f28068}
      ${css.source}
    </style>
    <div id="mounted"></div><script type="module" src="/ui.js"></script>
  `)
  })
}

test('browser chat card, responsive panel and handoff work end to end in a real tab', chromiumTest, async (t) => {
  const { browser, app, base, page, launch } = await fixtureApp(t)
  await browser.openApproved(origin)
  const sessionId = browser.status().sessionId
  assert.ok(sessionId)
  await mountPanel(app, sessionId)
  const desktop = await launch({ headless: true, chromiumSandbox: true })
  t.after(() => desktop.close())
  const tab = await desktop.newPage({ viewport: { width: 390, height: 844 } })
  tab.setDefaultTimeout(6000)
  const errors: string[] = []
  tab.on('pageerror', (err) => errors.push(err.message))
  tab.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await tab.goto(base)
  const button = (name: string) => tab.getByRole('button', { name, exact: true })
  await button('Open browser').click()
  await button('Take control').waitFor()
  const image = tab.locator('.db-surface')
  await image.waitFor()
  const mobileBox = await image.boundingBox()
  assert.ok(mobileBox && mobileBox.width > 345)
  assert.equal(await tab.evaluate(() => document.body.scrollWidth), 390)
  await button('Take control').click()
  await button('End session').waitFor()
  assert.equal(browser.status().mode, 'manual')
  await tab.setViewportSize({ width: 1024, height: 800 })
  await button('Desktop view').click()
  await button('Phone view').waitFor()
  await tab.waitForFunction(() => document.querySelector<HTMLImageElement>('.db-surface')?.naturalWidth === 1024)
  const size = await image.boundingBox()
  assert.ok(size)
  const scale = size.width / 1024
  await image.click({ position: { x: 65 * scale, y: 28 * scale } })
  await page().getByText('Selection complete').waitFor()
  await tab.keyboard.press('Tab')
  await tab.keyboard.type('sample')
  await page().waitForFunction(() => document.querySelector('input')?.value === 'sample')
  await button('Type in selected field').click()
  await tab.getByLabel('Insert text in focused page field').fill('typed')
  await button('Insert').click()
  await page().waitForFunction(() => document.querySelector('input')?.value === 'sampletyped')
  await button('Hand back to OpenDawn').click()
  await tab.locator('output').getByText('Selection complete', { exact: false }).waitFor()
  assert.doesNotMatch(await tab.locator('output').innerText(), /sample|typed|secret/)
  await button('Take control').click()
  await button('End session').waitFor()
  const address = tab.getByRole('textbox', { name: 'Page address' })
  await address.fill(origin + '/second')
  await address.press('Enter')
  await page().getByText('Other content').waitFor()
  await button('Close browser panel').click()
  await tab.getByText('End this browser session?').waitFor()
  await button('End session').click()
  await tab.getByText('Browser closed').waitFor()
  assert.equal(browser.status().mode, 'closed')
  assert.deepEqual(errors, [])
})

test('research only accepts direct public HTTPS document links and never guesses stripped destinations', () => {
  assert.equal(researchAddress(origin + '/topic#reading'), origin + '/topic')
  assert.equal(researchAddress(docs + '/%C3%A9cole'), docs + '/%C3%A9cole')
  assert.equal(researchAddress(docs + '/abs/2401.10004'), docs + '/abs/2401.10004')
  for (const input of [
    'https://localhost/',
    'https://10.1.2.3/',
    'file:///tmp',
    'http://example.org/topic',
    'https://name:secret@example.org/',
    'https://login.example.org/article',
    origin + '/topic?auth=token',
    origin + '/?utm_source=opendawn',
    origin + '/files/report.zip',
    origin + '/logout',
    origin + '/%75nsubscribe',
    origin + '/settings',
    origin + '/%2Fprofile',
    origin + '/a%3Fb',
    origin + '/doc/' + 'abcdef'.repeat(6),
    origin + '/docs/679ce14e-4de3-43cd-a16c-9b759e8b5918',
    origin + '/a'.repeat(700),
  ])
    assert.equal(researchAddress(input), '', input)
  assert.equal(researchAddress(origin + '/ordinary', 'Delete my account'), '')
})

test('research transport pins DNS, enforces TLS, sends no personal headers and never follows redirects', async (t) => {
  const { requests } = linkedSites(t)
  let bytes = 0
  const read = (url: string) =>
    readDocument(url, AbortSignal.timeout(5000), (data) => {
      bytes += data.length
    })
  await assert.rejects(read('https://private.opendawn.example.org/ordinary'), /public destinations/)
  await assert.rejects(read('https://mixed.opendawn.example.org/ordinary'), /public destinations/)
  await assert.rejects(read(origin + '/account'), /unavailable/)
  assert.equal(requests.length, 0)
  const result = await read(origin + '/first')
  assert.equal(bytes, result.body.length)
  assert.match(result.contentType, /^text\/html;/)
  const first = requests[0]
  assert.equal(first.hostname, '8.8.8.8')
  assert.equal(first.servername, 'fixture.opendawn.example.org')
  assert.equal(first.rejectUnauthorized, true)
  assert.equal(first.agent, false)
  assert.equal(first.method, 'GET')
  assert.deepEqual(first.headers, {
    Host: 'fixture.opendawn.example.org',
    Accept: 'text/html, text/plain',
    'Accept-Encoding': 'identity',
    'User-Agent': 'OpenDawn-Agent/1.0',
  })
  await assert.rejects(read(origin + '/moved'), /redirect/)
  assert.equal(requests.length, 2)
  await assert.rejects(read(origin + '/huge'), /limit/)
  for (const path of ['/binary', '/attachment', '/compressed'])
    await assert.rejects(read(origin + path), /uncompressed/)
})

test('browser falls back only on missing executables and never disables the OS sandbox', async (t) => {
  const browser = new LocalBrowser()
  t.after(() => browser.close())
  const channels: (string | undefined)[] = []
  let missing = true
  t.mock.method(chromium, 'launch', async (options: LaunchOptions) => {
    assert.equal(options.chromiumSandbox, true)
    assert.equal(options.proxy?.bypass, '<-loopback>')
    assert.equal(options.args?.includes('--no-sandbox'), false)
    channels.push(options.channel)
    throw new Error(missing ? "Executable doesn't exist" : 'Host sandbox refused launch')
  })
  await assert.rejects(browser.openApproved(origin), /playwright install/)
  assert.deepEqual(channels, [undefined, 'chromium', 'chrome'])
  missing = false
  await assert.rejects(browser.openApproved(origin), /sandboxed Chromium/)
  assert.deepEqual(channels, [undefined, 'chromium', 'chrome', undefined])
  assert.equal(browser.status().mode, 'closed')
})

test(
  'research groups require explicit selection, one visit and separate approval before a model sees excerpts',
  chromiumTest,
  async (t) => {
    const { browser, get, post, page } = await fixtureApp(t)
    const { requests } = linkedSites(t)
    const initial = await browser.openApproved(origin + '/shelf')
    const { id, sessionId } = await get()
    assert.equal((await post('links', id, undefined, false)).status, 403)
    const list: BrowserLinks = await (await post('links', id)).json()
    assert.deepEqual(
      list.items.map(({ title }) => title),
      [
        'Release notes',
        'Companion paper',
        'Moved article',
        'Long article',
        'Slow article',
        'Long address',
        'Field notes',
        'Atlas',
        'Questions',
      ],
    )
    assert.equal(list.items[0].url, origin + '/first')
    assert.equal(list.items[1].url, docs + '/paper.txt')
    const { group } = list
    const keys = list.items.map((item) => item.key)
    const action = { group, choices: keys.slice(0, 3) }
    assert.equal((await post('share-links', id, action)).status, 400)
    for (const choices of [[], keys.slice(0, 4), [keys[0], keys[0]], [origin + '/first'], [crypto.randomUUID()]]) {
      assert.equal((await post('visit-links', id, { group, choices })).status, 400)
    }
    assert.equal((await post('visit-links', id, { ...action, url: origin + '/extra' })).status, 400)
    assert.equal((await post('visit-links', id, { ...action, group: crypto.randomUUID() })).status, 409)
    assert.equal(requests.length, 0)
    const visit = await post('visit-links', id, action)
    const review: BrowserReview = await visit.json()
    assert.equal(visit.status, 200, JSON.stringify(review))
    assert.equal(review.results.length, 3)
    assert.deepEqual(
      requests.map((item) => item.path),
      ['/first', '/paper.txt', '/moved'],
    )
    assert.equal(review.results[0].title, 'First report', JSON.stringify(review.results[0]))
    assert.equal(review.results[0].text, 'Publishers recorded 42 releases.')
    assert.equal(review.results[1].text, 'The accompanying report counted 14 surveys.')
    assert.match(review.results[2].error ?? '', /redirect/)
    assert.doesNotMatch(JSON.stringify(review), /secret-[abcde]/)
    assert.equal((await post('visit-links', id, action)).status, 400)
    assert.deepEqual(await browser.read(sessionId), initial)
    assert.equal(page().url(), origin + '/shelf')
    assert.equal((await post('share-links', id, action)).status, 400)
    const response = await post('share-links', id, { group, choices: [keys[1]] })
    assert.equal(response.status, 200)
    const { reading } = await response.json()
    assert.deepEqual(reading, await browser.read(sessionId))
    assert.deepEqual(reading.links, [])
    assert.deepEqual(reading.sources, [
      { title: 'Companion paper', url: docs + '/paper.txt', text: 'The accompanying report counted 14 surveys.' },
    ])
    assert.doesNotMatch(JSON.stringify(reading), /42 releases|secret|redirect/)
    assert.equal((await post('share-links', id, action)).status, 409)
    assert.equal((await post('take', id)).status, 200)
    await assert.rejects(browser.read(sessionId), /No page/)
    const manual = await get()
    assert.equal((await post('links', manual.id)).status, 409)
    assert.equal((await post('hand-back', manual.id)).status, 200)
    assert.deepEqual(await browser.read(sessionId), initial)
  },
)

test(
  'research rejects changed links, bounds source size and cancels in-flight reads on takeover or exit',
  chromiumTest,
  async (t) => {
    const { browser, get, post, page } = await fixtureApp(t)
    const { requests, waiting } = linkedSites(t)
    await browser.openApproved(origin + '/shelf')
    const { id } = await get()
    async function choose(...titles: string[]) {
      const { group, items }: BrowserLinks = await (await post('links', id)).json()
      const choices = titles.map((title) => items.find((item) => item.title === title)!.key)
      return { group, choices }
    }
    const changed = await choose('Release notes')
    await page()
      .getByText('Release notes')
      .evaluate((node) => node.setAttribute('href', '/changed'))
    assert.equal((await post('visit-links', id, changed)).status, 400)
    assert.equal(requests.length, 0)
    const long = await choose('Long article')
    const review: BrowserReview = await (await post('visit-links', id, long)).json()
    assert.equal(review.results[0].text?.length, 5000)
    assert.equal(review.results[0].title.length, 200)
    assert.equal((await post('cancel-links', id, long)).status, 200)
    assert.equal((await post('share-links', id, long)).status, 409)
    const slow = await choose('Slow article', 'Long address')
    const pending = post('visit-links', id, slow)
    await waiting
    assert.equal((await get()).visiting, slow.choices[0])
    assert.equal((await post('take', id)).status, 200)
    assert.equal((await pending).status, 400)
    assert.equal(requests.at(-1)?.signal?.aborted, true)
    assert.deepEqual(
      requests.map((req) => req.path),
      ['/long', '/wait'],
    )
    assert.equal((await post('share-links', id, slow)).status, 409)
    assert.equal((await get()).mode, 'manual')
    assert.equal(page().url(), origin + '/shelf')
  },
)

test(
  'Explore links supports small screens, explicit review, cancellation and reusable citations',
  chromiumTest,
  async (t) => {
    const { browser, app, base, launch, page } = await fixtureApp(t)
    const { requests, waiting } = linkedSites(t)
    await browser.openApproved(origin + '/shelf')
    const sessionId = browser.status().sessionId
    assert.ok(sessionId)
    await mountPanel(app, sessionId)
    const desktop = await launch({ headless: true, chromiumSandbox: true })
    t.after(() => desktop.close())
    const tab = await desktop.newPage({ viewport: { width: 288, height: 580 }, hasTouch: true })
    tab.setDefaultTimeout(6000)
    const errors: string[] = []
    tab.on('pageerror', (err) => errors.push(err.message))
    tab.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    await tab.route('**/*', async (route) => {
      if (
        route
          .request()
          .url()
          .startsWith(base + '/')
      )
        return route.continue()
      errors.push('Unexpected external request')
      return route.abort()
    })
    await tab.goto(base)
    const button = (name: string) => tab.getByRole('button', { name, exact: true })
    const checkbox = (name: RegExp) => tab.getByRole('checkbox', { name })
    const fit = async () => {
      const overflow = await tab.evaluate(() =>
        [
          document.body,
          ...document.querySelectorAll(
            '.opendawn-browser, .opendawn-browser-card, .db-explore-content, .db-research-actions, .db-citations, .db-action',
          ),
        ]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.className || 'body'),
      )
      assert.deepEqual(overflow, [])
    }
    await button('Open browser').click()
    await button('Explore links').click()
    await checkbox(/Release notes/).waitFor()
    await tab.getByText('Read current page text').click()
    await tab
      .locator('.db-excerpt')
      .getByText(/Research reading list/)
      .waitFor()
    await tab.keyboard.press('Escape')
    await tab.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Explore links')
    await tab.keyboard.press('Enter')
    await checkbox(/Release notes/).waitFor()
    assert.equal(await button('Review links').isDisabled(), true)
    await checkbox(/Release notes/).check()
    await tab.getByRole('searchbox', { name: 'Filter links' }).fill('companion')
    assert.equal(await tab.getByRole('checkbox').count(), 1)
    await checkbox(/Companion paper/).check()
    await tab.getByRole('searchbox', { name: 'Filter links' }).clear()
    assert.equal(await checkbox(/Release notes/).isChecked(), true)
    await checkbox(/Moved article/).check()
    assert.equal(await checkbox(/Long address/).isDisabled(), true)
    await fit()
    await button('Review links').click()
    await tab.getByRole('heading', { name: 'Review destinations' }).waitFor()
    assert.deepEqual(await tab.locator('.db-link-info [dir="ltr"]').allInnerTexts(), [
      origin + '/first',
      docs + '/paper.txt',
      origin + '/moved',
    ])
    await fit()
    await button('Edit selection').click()
    assert.equal(await checkbox(/Companion paper/).isChecked(), true)
    await button('Review links').click()
    assert.equal(requests.length, 0)
    await button('Visit 3 links').click()
    await tab.getByRole('heading', { name: 'Review sources' }).waitFor()
    await tab.getByText(/Skipped a redirect/).waitFor()
    await fit()
    await tab.getByText('Read excerpt', { exact: true }).nth(1).click()
    await tab.getByText('Publishers recorded 42 releases.').waitFor()
    assert.equal((await browser.read(sessionId)).sources, undefined)
    await checkbox(/First report/).uncheck()
    await checkbox(/Companion paper/).uncheck()
    assert.equal(await button('Share with OpenDawn').isDisabled(), true)
    await checkbox(/Companion paper/).check()
    await button('Share with OpenDawn').click()
    await tab.getByText('1 source', { exact: true }).click()
    await button('Copy URL for Companion paper').waitFor()
    assert.equal(await tab.locator('.db-citation [dir="ltr"]').innerText(), docs + '/paper.txt')
    await fit()
    assert.deepEqual(
      (await browser.read(sessionId)).sources?.map((source) => source.url),
      [docs + '/paper.txt'],
    )

    await button('Open browser').click()
    await button('Explore links').click()
    await checkbox(/Slow article/).check()
    await checkbox(/Long address/).check()
    await button('Review links').click()
    await fit()
    await button('Visit 2 links').click()
    await waiting
    const cancelled = new Promise<void>((resolve) =>
      requests.at(-1)!.signal!.addEventListener('abort', () => resolve(), { once: true }),
    )
    await button('Cancel').click()
    await cancelled
    await button('Explore links').waitFor()
    assert.equal(page().url(), origin + '/shelf')
    assert.deepEqual(
      requests.map((item) => item.path),
      ['/first', '/paper.txt', '/moved', '/wait'],
    )
    assert.deepEqual(
      (await browser.read(sessionId)).sources?.map((source) => source.url),
      [docs + '/paper.txt'],
    )
    await button('Take control').click()
    await button('End session').waitFor()
    await fit()
    await tab.locator('.db-surface').focus()
    await tab.keyboard.press('Escape')
    await tab.waitForFunction(() => document.activeElement?.classList.contains('opendawn-browser'))
    await tab.keyboard.press('Escape')
    await tab.getByText('End this browser session?').waitFor()
    await tab.keyboard.press('Escape')
    await tab.getByText('End this browser session?').waitFor({ state: 'hidden' })
    await button('End session').click()
    await button('End session').click()
    await tab.getByText('Browser closed').waitFor()
    await tab.getByText('1 source', { exact: true }).click()
    await button('Copy URL for Companion paper').waitFor()
    assert.deepEqual(errors, [])
  },
)

const guidanceHTML = `<!doctype html><meta charset="utf-8"><title>Fictional Studio</title>
<style>body{font:16px sans-serif;margin:16px}a{display:block;line-height:24px;width:max-content}</style>
<nav id="public"></nav>
<a href="/moved">Locations</a><a href="/wait">Roadmap</a>
<p>Private body details must not be in model data.</p>
<input value="secret-field"><input type="password" hidden>
<form><a href="/post-form">Export</a><button>Pricing</button></form>
<a href="/account">Member area</a><a href="/login">Files</a><a href="/pay">Premium</a>
<a href="/data" onclick="return false">Unsafe handler</a><a href="/strike" data-method="post">Unsafe action</a>
<a href="/orders">Details</a><a href="/offer">Buy now</a><a href="/report" download>Report</a>
<a href="https://other.example.org/docs">Other site</a>
<a href="/path?key=private">Hidden query</a><a style="visibility:hidden" href="/invisible">Hidden</a>
<a href="/hidden-label">Visible<span style="opacity:0">Invisible label</span></a>
<a href="/contact">member@example.org</a><a href="/inside" style="position:absolute;top:1400px">Off screen</a>
<script>
  document.cookie="personal=initial"
  localStorage.setItem("personal","initial")
  document.querySelector("nav").innerHTML='<a id="prices" href="/pricing">Pricing and plans</a><a href="/docs">Documentation</a>'
  document.getElementById("prices").addEventListener("click", ()=>{document.title="Clicked a handler"})
</script>`

function localGuideModel(t: TestContext, app: express.Express, base: string) {
  const previous = process.env.OPENDAWN_OLLAMA_URL
  process.env.OPENDAWN_OLLAMA_URL = base
  t.after(() => {
    if (previous === undefined) delete process.env.OPENDAWN_OLLAMA_URL
    else process.env.OPENDAWN_OLLAMA_URL = previous
  })
  let calls = 0
  const answers = { fake: false, remote: false }
  const prompts: { topic: string; links: { key: string; title: string }[] }[] = []
  app.get('/api/tags', (_, res) => {
    calls++
    res.json({ models: [{ model: 'studio:1b' }] })
  })
  app.post('/api/show', (_, res) => {
    calls++
    res.json({ capabilities: ['completion'], remote: answers.remote })
  })
  app.post('/api/chat', (req, res) => {
    calls++
    const value = JSON.parse(req.body.messages[1].content)
    prompts.push(value)
    const choice = value.links.find((row: { title: string }) => row.title === 'Pricing and plans')
    res.type('application/x-ndjson').send(
      JSON.stringify({
        message: {
          content: JSON.stringify(
            answers.fake ? { key: 'unknown', url: 'https://outside.example.org/' } : { key: choice.key },
          ),
        },
        done: true,
      }) + '\n',
    )
  })
  return { answers, prompts, calls: () => calls }
}

test(
  'live suggestions hold one visible same-site link, validate the DOM, and open only a reviewed public page',
  { ...chromiumTest, timeout: 75000 },
  async (t) => {
    const { browser, app, base, post, get, page, afterApproval } = await fixtureApp(t, guidanceHTML)
    const { requests, waiting } = linkedSites(t)
    const model = localGuideModel(t, app, base)
    await browser.openApproved(origin + '/guide')
    const { id, sessionId } = await get()
    const suggest = async (topic = 'Show me prices', ollama = false) => {
      const res = await post('suggest', id, { topic, ollama })
      const data = await res.json()
      assert.equal(res.status, 200, JSON.stringify(data))
      return data as BrowserSuggestion
    }
    const approve = (key: string) => post('approve-suggestion', id, { key })
    const cancel = (key: string) => post('cancel-suggestion', id, { key })
    assert.equal((await post('suggest', id, { topic: 'Plans', ollama: false }, false)).status, 403)
    for (const action of [
      { topic: '', ollama: false },
      { topic: 'foo@example.org', ollama: true },
      { topic: 'password reset', ollama: true },
      { topic: 'plans', ollama: true, provider: 'codex' },
      { topic: 'plans', ollama: false, url: origin + '/pricing' },
      { topic: 'plans', ollama: false, script: 'run()' },
      { topic: 'plans', ollama: 'false' },
    ])
      assert.equal((await post('suggest', id, action)).status, 400)
    assert.equal(model.calls(), 0)
    const ranked = await suggest()
    assert.equal(ranked.url, origin + '/pricing')
    assert.equal(ranked.source, 'rules')
    assert.equal(model.calls(), 0)
    assert.equal((await approve(crypto.randomUUID())).status, 409)
    assert.equal((await post('approve-suggestion', id, { ...ranked })).status, 400)
    assert.equal(
      (await post('approve-suggestion', id, { key: ranked.key, kind: 'click', x: 2, y: 3 })).status,
      400,
    )
    assert.equal((await cancel(ranked.key)).status, 200)
    assert.equal((await approve(ranked.key)).status, 409)
    assert.equal((await post('suggest', id, { topic: 'Unknown topic', ollama: false })).status, 400)

    const local = await suggest('team licence costs', true)
    assert.equal(local.source, 'ollama')
    assert.equal(local.title, 'Pricing and plans')
    assert.equal(model.calls(), 3)
    assert.deepEqual(
      model.prompts[0].links.map((link) => link.title),
      ['Pricing and plans', 'Documentation', 'Locations', 'Roadmap'],
    )
    assert.ok(model.prompts[0].links.every((link) => /^K\d{3}$/.test(link.key)))
    assert.equal(new Set(model.prompts[0].links.map((link) => link.key)).size, 4)
    assert.equal((await approve(model.prompts[0].links[0].key)).status, 400)
    assert.doesNotMatch(
      JSON.stringify(model.prompts),
      /https|example|private|body details|field|personal|secret|form|handler|login|unsafe|off screen/i,
    )
    model.answers.fake = true
    const failedModel = await suggest('documentation', true)
    assert.equal(failedModel.url, origin + '/docs')
    assert.equal(failedModel.source, 'fallback')
    assert.equal((await approve(local.key)).status, 409)
    model.answers.remote = true
    assert.equal((await suggest('prices', true)).source, 'fallback')
    assert.equal(model.prompts.length, 2)
    assert.equal(requests.length, 0)
    const anchor = page().locator('#prices')
    const staleHref = await suggest()
    await anchor.evaluate((a) => a.setAttribute('href', '/elsewhere'))
    assert.equal((await approve(staleHref.key)).status, 400)
    assert.equal((await approve(staleHref.key)).status, 409)
    await anchor.evaluate((a) => a.setAttribute('href', '/pricing'))
    const staleLabel = await suggest()
    await anchor.evaluate((a) => {
      a.textContent = 'Different plans'
    })
    assert.equal((await approve(staleLabel.key)).status, 400)
    await anchor.evaluate((a) => {
      a.textContent = 'Pricing and plans'
    })
    const staleNode = await suggest()
    await anchor.evaluate((a) => a.replaceWith(a.cloneNode(true)))
    assert.equal((await approve(staleNode.key)).status, 400)
    const staleNav = await suggest()
    await page().evaluate(() => {
      history.pushState({}, '', '/other')
      history.pushState({}, '', '/guide')
    })
    assert.equal((await approve(staleNav.key)).status, 400)
    const timed = await suggest()
    const clock = t.mock.method(Date, 'now', () => timed.expiresAt + 1)
    try {
      assert.equal((await approve(timed.key)).status, 400)
    } finally {
      clock.mock.restore()
    }
    await page()
      .locator('[type=password]')
      .evaluate((node: HTMLInputElement) => {
        node.hidden = false
      })
    assert.equal((await post('suggest', id, { topic: 'prices', ollama: true })).status, 400)
    await page()
      .locator('[type=password]')
      .evaluate((node: HTMLInputElement) => {
        node.hidden = true
      })
    assert.equal(requests.length, 0)
    const redirected = await approve((await suggest('locations')).key)
    assert.equal(redirected.status, 400)
    assert.match((await redirected.json()).error, /redirect/)
    assert.equal(page().url(), origin + '/guide')
    await anchor.evaluate((a) => a.setAttribute('href', '/blank'))
    const blank = await approve((await suggest()).key)
    assert.equal(blank.status, 400)
    assert.match((await blank.json()).error, /No visible text/)
    assert.equal(page().url(), origin + '/guide')
    await anchor.evaluate((a) => a.setAttribute('href', '/pricing'))
    const slow = await suggest('roadmap')
    const opening = approve(slow.key)
    await waiting
    assert.equal((await approve(slow.key)).status, 409)
    assert.equal((await cancel(slow.key)).status, 200)
    assert.equal((await opening).status, 409)
    assert.ok(requests.at(-1)?.signal?.aborted)
    assert.equal(page().url(), origin + '/guide')

    const target = await suggest()
    const res = await approve(target.key)
    const result = await res.json()
    assert.equal(res.status, 200, JSON.stringify(result))
    assert.notEqual(result.id, id)
    assert.equal(result.url, origin + '/pricing')
    assert.equal((await approve(target.key)).status, 409)
    assert.equal(browser.status().sessionId, sessionId)
    const view = await get()
    assert.equal(view.id, result.id)
    assert.equal(view.restricted, true)
    assert.equal(view.title, 'Public prices')
    assert.match((await browser.read(sessionId)).text, /Business is AUD \$26/)
    const opened = afterApproval.at(-1)
    assert.ok(opened)
    assert.deepEqual(await opened.evaluate(() => [document.cookie, localStorage.getItem('personal')]), ['', null])
    assert.deepEqual(requests.map((req) => req.path).sort(), [
      '/app.js',
      '/blank',
      '/moved',
      '/pricing',
      '/style.css',
      '/wait',
    ])
    for (const row of requests) {
      assert.equal(row.method, 'GET')
      assert.equal(row.servername, 'fixture.opendawn.example.org')
      assert.doesNotMatch(JSON.stringify(row.headers), /cookie|authorization|referer|personal|token/i)
    }
    // The destination contains a JS-generated link. Another proposal is
    // possible but it cannot run without a separate review and fresh lease.
    const second = await (await post('suggest', view.id, { topic: 'release notes', ollama: false })).json()
    assert.equal(second.url, origin + '/first')
    assert.equal((await post('take', view.id)).status, 200)
    const manual = await get()
    assert.equal(manual.mode, 'manual')
    assert.equal((await post('approve-suggestion', manual.id, { key: second.key })).status, 409)
    assert.equal((await post('suggest', manual.id, { topic: 'plans', ollama: false })).status, 409)
    assert.equal((await post('input', manual.id, { kind: 'type', text: 'fictional' })).status, 200)
    assert.equal((await post('hand-back', manual.id)).status, 200)
    const returned = await get()
    assert.equal(returned.suggestionBlocked, true)
    assert.equal((await post('approve-suggestion', returned.id, { key: second.key })).status, 409)
    assert.equal((await post('suggest', returned.id, { topic: 'release notes', ollama: true })).status, 400)
    assert.equal(model.prompts.length, 2)
    assert.equal(requests.length, 6)
  },
)

test(
  'navigation panel asks before matching and opening, supports keyboard review and hands back a JavaScript page',
  { ...chromiumTest, timeout: 155000 },
  async (t) => {
    for (const engine of [chromium, webkit])
      await t.test(
        engine.name(),
        { skip: engine === webkit && !existsSync(webkit.executablePath()) ? 'Install Playwright WebKit.' : false },
        async (t) => {
          const { browser, app, base, launch } = await fixtureApp(t, guidanceHTML)
          const { requests } = linkedSites(t)
          const model = localGuideModel(t, app, base)
          const visited: string[] = []
          await browser.openApproved(origin + '/guide')
          const { sessionId } = browser.status()
          assert.ok(sessionId)
          await mountPanel(app, sessionId)
          const desktop =
            engine === chromium
              ? await launch({ headless: true, chromiumSandbox: true })
              : await engine.launch({ headless: true })
          t.after(() => desktop.close())
          const context = await desktop.newContext({
            viewport: engine === chromium ? { width: 1024, height: 768 } : { width: 288, height: 580 },
            reducedMotion: 'reduce',
          })
          const tab = await context.newPage()
          tab.setDefaultTimeout(12000)
          const problems: string[] = []
          tab.on('pageerror', (e) => problems.push(e.message))
          await tab.route('**/*', (route) => {
            const url = new URL(route.request().url())
            if (!['http:', 'https:'].includes(url.protocol)) return route.continue()
            if (url.origin !== base) {
              problems.push(url.origin)
              return route.abort()
            }
            if (route.request().method() === 'POST') visited.push(url.pathname)
            return route.continue()
          })
          const button = (name: string) => tab.getByRole('button', { name, exact: true })
          const enter = (name: string) => button(name).press('Enter')
          const check = async (tag: string) => {
            const wide = await tab
              .locator('.opendawn-browser, .opendawn-browser :not(input,.db-step,.db-site > div)')
              .evaluateAll((nodes) =>
                nodes
                  .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1)
                  .map((n) => [n.className, n.clientWidth, n.scrollWidth]),
              )
            assert.deepEqual(wide, [], tag)
            if (process.env.OPENDAWN_WEB_CAPTURE)
              await tab.screenshot({
                path: '.local/qa/webguide/' + engine.name() + '-' + tag + '.png',
                animations: 'disabled',
              })
            if (engine === chromium && process.env.OPENDAWN_WEB_AXE) {
              const { AxeBuilder } = await import('@axe-core/playwright')
              const scan = await new AxeBuilder({ page: tab })
                .include('.opendawn-browser')
                .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
                .analyze()
              assert.deepEqual(
                scan.violations.map((v) => [v.id, v.nodes.map((node) => [node.target, node.failureSummary])]),
                [],
                tag,
              )
            }
          }
          await tab.goto(base)
          await enter('Open browser')
          await button('Help me navigate').waitFor()
          await tab.locator('.db-surface').waitFor()
          await check('live')
          await enter('Help me navigate')
          const topic = tab.getByRole('textbox', { name: 'What are you looking for?' })
          await topic.fill('Find pricing')
          assert.equal(await tab.getByRole('checkbox').isChecked(), false)
          await tab.getByRole('checkbox').check()
          await check('topic')
          await button('Suggest next step').evaluate((node: HTMLButtonElement) => node.click())
          assert.equal(visited.length, 0)
          await enter('Suggest next step')
          await button('Open page').waitFor()
          assert.equal(await tab.locator('.db-guide-url').innerText(), origin + '/pricing')
          assert.equal(model.calls(), 3)
          await check('proposal')
          await button('Open page').evaluate((node: HTMLButtonElement) => node.click())
          assert.equal(requests.length, 0)
          await enter('Back')
          await topic.waitFor()
          await tab.getByRole('checkbox').uncheck()
          await enter('Suggest next step')
          await button('Open page').waitFor()
          assert.equal(model.calls(), 3)
          assert.equal(requests.length, 0)
          await enter('Open page')
          await tab.getByText(/Read-only page · Public prices/).waitFor({ timeout: 24000 })
          assert.equal(visited.filter((path) => path.endsWith('/approve-suggestion')).length, 1)
          assert.equal(visited.filter((path) => path.endsWith('/cancel-suggestion')).length, 1)
          assert.deepEqual(requests.map((r) => r.path).sort(), ['/app.js', '/pricing', '/style.css'])
          await check('rendered')
          await enter('End browser session')
          await enter('Cancel')
          await enter('Take control')
          await button('End session').waitFor()
          await tab.getByText(/Reload to enable normal browsing/).waitFor()
          await tab.getByRole('button', { name: /^Hand back/ }).press('Enter')
          await tab
            .locator('output')
            .filter({ hasText: /AUD \$26/ })
            .waitFor()
          assert.deepEqual(problems, [])
        },
      )
  },
)
