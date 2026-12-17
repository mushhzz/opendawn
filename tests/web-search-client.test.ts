import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { EventEmitter, once } from 'node:events'
import { existsSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import https, { type RequestOptions } from 'node:https'
import { Readable } from 'node:stream'
import test from 'node:test'
import express from 'express'
import { chromium, webkit } from 'playwright'
import { searchRouter } from '../server/browser/search.ts'
import type { BrowserReading } from '../shared/browser.ts'

// Exercise the real component and shared modal without loading a workspace,
// sending a message, contacting a remote service, or opening a result page.
async function bundle(research = false) {
  const { build } = await import('vite')
  const entry = 'virtual:web-search-test'
  const output = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: { write: false, assetsInlineLimit: 1_000_000, rolldownOptions: { input: entry } },
    plugins: [
      {
        name: 'web-search-test',
        resolveId(id) {
          if (id === entry) return entry
        },
        load(id) {
          if (id === entry)
            return [
              "import {createRoot} from 'react-dom/client'",
              "import {createElement as h, StrictMode, useState} from 'react'",
              "import '/src/styles.css'",
              "import {WebSearch} from '/src/browser/WebSearch.tsx'",
              "const flow=document.body.dataset.flow, goal=flow==='goal'",
              "function Screen(){const [value,set]=useState('')",
              "return value?h('output',{},value):h(WebSearch,{initial:'Earth and space',onClose:()=>set('Closed'),",
              research
                ? "initialRequest:'Prepare a private project brief.',providerLabel:'Demo provider',goalMode:goal,initialUrls:goal?JSON.parse(document.body.dataset.sites):undefined,onResearch:async(token,text,format)=>{document.body.dataset.sent=JSON.stringify({token,text,format});if(flow)return(await fetch('/accepted',{method:'POST',headers:{'Content-Type':'application/json'},body:document.body.dataset.sent})).ok;return true},"
                : '',
              'onChoose:goal?undefined:(url,title,query)=>set(JSON.stringify({url,title,query}))})}',
              "createRoot(document.getElementById('root')).render(h(StrictMode,{},h(Screen)))",
            ].join('\n')
        },
      },
    ],
  })
  if (!('output' in output)) throw new Error('Could not build search fixture.')
  const js = output.output.find((file) => file.type === 'chunk' && file.isEntry)
  const css = output.output.find((file) => file.type === 'asset' && file.fileName.endsWith('.css'))
  assert.ok(js?.type === 'chunk' && css?.type === 'asset')
  return { js: js.code, css: css.source }
}

test(
  'web search in narrow WebKit stays local until Search, cancels stale results and supports keyboard review',
  {
    timeout: 35_000,
    skip: existsSync(webkit.executablePath()) ? false : 'Install Playwright WebKit for the dialog test.',
  },
  async (t) => {
    const frame = await bundle()
    const browser = await webkit.launch({ headless: true })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 320, height: 568 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(5000)
    const origin = 'http://127.0.0.1:18995'
    const calls: unknown[] = []
    const issues: string[] = []
    page.on('pageerror', (err) => issues.push(err.message))
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const results = Array.from({ length: 8 }, (_, i) => ({
      title: 'Solar eclipse ' + i,
      url: 'https://example.org/eclipses/' + (i === 3 ? 'y'.repeat(175) : i),
      snippet:
        i === 4
          ? '<img src="https://tracking.example/icon">'
          : 'An eclipse happens when the Moon moves across the face of the Sun.',
    }))
    await page.route('**/*', async (route) => {
      const req = route.request()
      if (req.url() === origin + '/')
        return route.fulfill({
          contentType: 'text/html',
          body:
            '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Search</title><style>' +
            frame.css +
            '</style></head><body><main id="root"></main><script type="module" src="/ui.js"></script></body></html>',
        })
      if (req.url() === origin + '/ui.js') return route.fulfill({ contentType: 'text/javascript', body: frame.js })
      if (
        req.url() !== origin + '/api/web-search' ||
        req.method() !== 'POST' ||
        req.headers()['x-opendawn'] !== '1'
      ) {
        issues.push('Unexpected network request ' + req.url())
        return route.abort()
      }
      const input = req.postDataJSON()
      calls.push(input)
      if (input.query === 'waiting') {
        started.resolve()
        await release.promise
        return route
          .fulfill({ json: { results: [{ title: 'Late', url: 'https://example.org/late', snippet: '' }] } })
          .catch(() => {})
      }
      if (input.provider === 'searxng')
        return route.fulfill({ status: 409, json: { error: 'Connect local SearXNG first.' } })
      return route.fulfill({ json: { results: input.query === 'none' ? [] : results } })
    })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const query = page.getByRole('textbox', { name: 'Search terms' })
    const search = button('Search')
    const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim())
    const fit = async () => {
      const wide = await page
        .locator('.opendawn-web-search, .ws-body, .ws-controls, .ws-row, .ws-results, .ws-results :not(.sr-only)')
        .evaluateAll((nodes) =>
          nodes
            .filter((node) => node.clientWidth && node.scrollWidth > node.clientWidth + 1)
            .map((node) => [node.tagName, node.className, node.clientWidth, node.scrollWidth]),
        )
      assert.deepEqual(wide, [])
    }
    await page.goto(origin)
    await query.waitFor()
    assert.equal(await query.inputValue(), 'Earth and space')
    assert.ok(await query.evaluate((node) => document.activeElement === node))
    await page.getByText(/Wikimedia receives/).waitFor()
    await button('Crossref').click()
    await page.getByText(/Crossref.*receives/).waitFor()
    await query.fill('not sent yet')
    await search.evaluate((node: HTMLButtonElement) => node.click())
    await fit()
    assert.deepEqual(calls, [])
    await query.fill('a'.repeat(241))
    await page.getByRole('alert').waitFor()
    assert.ok(await search.isDisabled())
    await query.press('Enter')
    assert.deepEqual(calls, [])
    await query.fill('waiting')
    await query.press('Enter')
    await started.promise
    await button('Cancel').click()
    await button('SearXNG').click()
    await page.getByText(/search engines may also receive/).waitFor()
    assert.deepEqual(calls, [{ provider: 'crossref', query: 'waiting' }])
    await query.fill('example')
    await search.click()
    await page.getByRole('alert').getByText('Connect local SearXNG first.').waitFor()
    await fit()
    await button('Wikipedia').click()
    await query.fill('none')
    await query.press('Enter')
    await page.getByText(/No results to review/).waitFor()
    await query.fill('  solar eclipse  ')
    await query.press('Enter')
    await page.getByText('Solar eclipse 0', { exact: true }).waitFor()
    release.resolve()
    await page.getByText('Solar eclipse 7', { exact: true }).waitFor({ state: 'attached' })
    assert.equal(await page.locator('.ws-results img').count(), 0)
    assert.deepEqual(calls, [
      { provider: 'crossref', query: 'waiting' },
      { provider: 'searxng', query: 'example' },
      { provider: 'wikipedia', query: 'none' },
      { provider: 'wikipedia', query: 'solar eclipse' },
    ])
    await fit()
    await query.press('ArrowDown')
    assert.match((await focused())!, /Solar eclipse 0/)
    await page.keyboard.press('End')
    assert.match((await focused())!, /Solar eclipse 7/)
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowUp')
    assert.ok(await query.evaluate((node) => document.activeElement === node))
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark'
    })
    await page.setViewportSize({ width: 568, height: 320 })
    await fit()
    await page.setViewportSize({ width: 1120, height: 800 })
    await fit()
    await query.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    const chosen = await page.locator('output').textContent()
    assert.deepEqual(JSON.parse(chosen!), { url: results[1].url, title: results[1].title, query: 'solar eclipse' })
    await page.reload()
    await query.waitFor()
    await button('Clear search').click()
    assert.equal(await query.inputValue(), '')
    await query.press('Escape')
    await page.getByText('Closed', { exact: true }).waitFor()
    assert.equal(calls.length, 4)
    assert.deepEqual(issues, [])
  },
)

test(
  'keyboard-only multi-page search reviews destinations, cancellation and selective sharing at 320px',
  {
    timeout: 50000,
    skip: process.getuid?.() === 0,
  },
  async (t) => {
    const frame = await bundle(true)
    for (const engine of [webkit, chromium])
      await t.test(
        engine.name(),
        {
          skip:
            engine === webkit && !existsSync(webkit.executablePath())
              ? 'Install Playwright WebKit for this check.'
              : false,
        },
        async (t) => {
          const browser = await engine.launch({ headless: true })
          t.after(() => browser.close())
          const page = await browser.newPage({ viewport: { width: 320, height: 568 }, reducedMotion: 'reduce' })
          page.setDefaultTimeout(4800)
          const origin = 'http://127.0.0.1:18996'
          const issues: string[] = []
          const requests: { action: string; body: unknown }[] = []
          const results = ['Earth', 'Moon', 'Sun', 'Mars'].map((title, i) => ({
            title,
            url: 'https://example.org/info/' + (i === 2 ? 'x'.repeat(180) : title),
            snippet: 'Astronomy and life in the solar system.',
          }))
          const keys = ['earth', 'moon', 'sun', 'mars']
          const held = Promise.withResolvers<void>()
          t.after(() => held.resolve())
          let reads = 0
          page.on('pageerror', (err) => issues.push(err.message))
          await page.route('**/*', async (route) => {
            const req = route.request()
            if (req.url() === origin + '/')
              return route.fulfill({
                contentType: 'text/html',
                body:
                  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="opendawn-workspace" content="example"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Search</title><style>' +
                  frame.css +
                  '</style></head><body><main id="root"></main><script type="module" src="/ui.js"></script></body></html>',
              })
            if (req.url() === origin + '/ui.js')
              return route.fulfill({ contentType: 'text/javascript', body: frame.js })
            if (
              !req.url().startsWith(origin + '/api/web-search') ||
              req.method() !== 'POST' ||
              req.headers()['x-opendawn'] !== '1' ||
              req.headers()['x-opendawn-workspace'] !== 'example'
            ) {
              issues.push('Unexpected request ' + req.url())
              return route.abort()
            }
            const action = req.url().slice((origin + '/api/web-search').length)
            const body = req.postDataJSON()
            requests.push({ action, body })
            const expiresAt = Date.now() + 300_000
            if (action === '') {
              if (req.headers()['x-opendawn-research'] !== '1') issues.push('Missing reading flag')
              return route.fulfill({ json: { results, offer: { group: 'grp' + reads, keys, expiresAt } } })
            }
            if (action === '/read') {
              if (++reads === 1) await held.promise
              return route
                .fulfill({
                  json: {
                    expiresAt,
                    results: results.slice(0, 3).map(({ title, url }, i) => ({
                      title,
                      url,
                      key: keys[i],
                      ...(i === 1
                        ? { error: 'Skipped a redirect.' }
                        : {
                            text:
                              ('Public excerpt from ' + title + '. ').repeat(25) +
                              '<img src="https://tracker.example/hit">',
                          }),
                    })),
                  },
                })
                .catch(() => {})
            }
            if (action === '/share') return route.fulfill({ json: { token: 'trusted-token' } })
            if (action === '/cancel') return route.fulfill({ status: 204 })
            issues.push('Unknown search action ' + action)
            return route.abort()
          })
          const search = page.getByRole('textbox', { name: 'Search terms' })
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          const check = (name: string) => page.getByRole('checkbox', { name, exact: true })
          const activate = (name: string) => button(name).press('Enter')
          const fit = async (stage: string) => {
            const wide = await page
              .locator('.opendawn-web-search, .opendawn-web-search :not(.sr-only, textarea, select, option)')
              .evaluateAll((nodes) =>
                nodes
                  .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
                  .map((el) => [el.tagName, el.className, el.scrollWidth, el.clientWidth]),
              )
            assert.deepEqual(wide, [], stage)
          }
          const select = async () => {
            await search.press('Enter')
            await button('Select pages').waitFor()
            await fit('results')
            await activate('Select pages')
            await check('Select Earth').waitFor()
            assert.ok(await button('Review pages').isDisabled())
            // Mac WebKit skips non-text controls by default unless Option is held.
            await page.keyboard.press(engine === webkit ? 'Alt+Tab' : 'Tab')
            assert.equal(await check('Select Earth').evaluate((el) => el === document.activeElement), true)
            for (const title of ['Earth', 'Moon', 'Sun']) await check('Select ' + title).press('Space')
            assert.ok(await check('Select Mars').isDisabled())
            await fit('choose')
            await activate('Review pages')
            await page.getByText(/Sites can see/).waitFor()
            await fit('confirm')
            await activate('Back')
            assert.ok(await check('Select Moon').isChecked())
            await activate('Review pages')
          }
          await page.goto(origin)
          await search.fill('lunar cycle')
          assert.equal(requests.length, 0)
          await select()
          assert.deepEqual(requests, [{ action: '', body: { provider: 'wikipedia', query: 'lunar cycle' } }])
          await button('Read pages').evaluate((el: HTMLButtonElement) => el.click())
          assert.equal(requests.length, 1)
          await activate('Read pages')
          await button('Cancel reading').waitFor()
          await fit('loading')
          const cancel = page.waitForRequest('**/api/web-search/cancel')
          await activate('Cancel reading')
          await cancel
          held.resolve()
          await search.waitFor()
          assert.equal(await page.getByText('Choose excerpts').count(), 0)
          await select()
          await activate('Read pages')
          await page.getByText(/Skipped a redirect/).waitFor()
          await page.getByText(/Demo provider/).waitFor()
          assert.equal(await page.locator('.ws-excerpt img').count(), 0)
          assert.equal(await check('Share Moon').count(), 0)
          assert.ok(await button('Send to OpenDawn').isDisabled())
          assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 0)
          const question = page.getByRole('textbox', { name: 'Your request' })
          assert.equal(await question.inputValue(), 'Prepare a private project brief.')
          assert.doesNotMatch(
            JSON.stringify(requests),
            /private project|Public excerpt|example\.org|trusted-token/,
          )
          await fit('preview')
          await question.fill('  ')
          await check('Share Earth').press('Space')
          assert.ok(await button('Send 1 excerpt').isDisabled())
          await question.fill('Summarize these findings.')
          const output = page.getByRole('combobox', { name: 'Output' })
          assert.equal(await output.inputValue(), '')
          assert.deepEqual(await output.locator('option').allTextContents(), [
            'Auto',
            'Reply in chat',
            'Document',
            'Slides',
          ])
          await output.selectOption('slides')
          await page.setViewportSize({ width: 568, height: 320 })
          await fit('short')
          await page.setViewportSize({ width: 990, height: 700 })
          await page.evaluate(() => {
            document.documentElement.dataset.theme = 'dark'
          })
          await fit('desktop')
          assert.equal(await page.evaluate(() => document.body.dataset.sent), undefined)
          await button('Send 1 excerpt').evaluate((el: HTMLButtonElement) => el.click())
          assert.equal(requests.filter(({ action }) => action === '/share').length, 0)
          await activate('Send 1 excerpt')
          await page.getByText('Closed', { exact: true }).waitFor()
          assert.deepEqual(await page.evaluate(() => JSON.parse(document.body.dataset.sent!)), {
            token: 'trusted-token',
            text: 'Summarize these findings.',
            format: 'slides',
          })
          assert.deepEqual(
            requests.filter(({ action }) => action === '/share'),
            [{ action: '/share', body: { group: 'grp1', choices: ['earth'] } }],
          )
          assert.doesNotMatch(JSON.stringify(requests), /Summarize|Public excerpt|example\.org/)
          assert.deepEqual(issues, [])
        },
      )
  },
)

test(
  'site comparison reads a bounded queue, yields control, hands a goal five chosen sources and stops with partial evidence',
  {
    timeout: 110_000,
    skip: process.getuid?.() === 0,
  },
  async (t) => {
    const frame = await bundle(true)
    for (const engine of [chromium, webkit])
      await t.test(
        engine.name(),
        {
          skip: engine === webkit && !existsSync(webkit.executablePath()) ? 'Install Playwright WebKit.' : false,
        },
        async (t) => {
          const api = searchRouter()
          const app = express()
          const names = ['Cobalt', 'Indigo', 'Amber', 'Rose', 'Violet', 'Jade']
          const sites = names.map((name) => 'https://' + name.toLowerCase() + '.example.org/')
          const visited: string[] = []
          const received: { reading: BrowserReading; text: string; format?: string }[] = []
          const events: { path: string; body: unknown }[] = []
          const first = Promise.withResolvers<void>()
          const release = Promise.withResolvers<void>()
          const final = Promise.withResolvers<void>()
          const paused = Promise.withResolvers<void>()
          const lookupStarted = Promise.withResolvers<void>()
          const lookupStopped = Promise.withResolvers<void>()
          const response = (html: string, kind = 'text/html') =>
            Object.assign(Readable.from([Buffer.from(html)]), {
              headers: { 'content-type': kind },
              statusCode: 200,
            }) as unknown as IncomingMessage
          t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8' }])
          t.mock.method(https, 'request', (options: RequestOptions, deliver: (r: IncomingMessage) => void) => {
            assert.doesNotMatch(options.path!, /private|project|brief/i)
            if (options.servername === 'www.wikidata.org') {
              const params = new URL('https://www.wikidata.org' + options.path).searchParams
              const entity = params.get('entity')
              const term = params.get('search') || ''
              const data = entity
                ? {
                    claims: {
                      P856: [
                        {
                          rank: 'normal',
                          mainsnak: {
                            property: 'P856',
                            snaktype: 'value',
                            datatype: 'url',
                            datavalue: {
                              type: 'string',
                              value: sites[Number(entity.slice(1)) - 1],
                            },
                          },
                        },
                      ],
                    },
                  }
                : {
                    search: [
                      { id: 'Q' + (names.indexOf(term) + 1), label: term, description: 'Software company' },
                    ],
                  }
              return Object.assign(new EventEmitter(), {
                end: () => deliver(response(JSON.stringify(data), 'application/json')),
              })
            }
            assert.equal(options.servername, 'en.wikipedia.org')
            if (options.path?.includes('q=Pause')) {
              options.signal?.addEventListener('abort', () => lookupStopped.resolve())
              return Object.assign(new EventEmitter(), { end: () => lookupStarted.resolve() })
            }
            return Object.assign(new EventEmitter(), {
              end: () =>
                deliver(
                  response(
                    JSON.stringify({
                      pages: [
                        { title: 'Acacia', key: 'Acacia', excerpt: 'An index snippet' },
                        { title: 'Gum', key: 'Gum', excerpt: 'A second snippet' },
                      ],
                    }),
                    'application/json',
                  ),
                ),
            })
          })
          t.mock.method(https, 'get', (options: RequestOptions, deliver: (r: IncomingMessage) => void) => {
            const url = 'https://' + options.servername + options.path
            visited.push(url)
            const n = sites.findIndex((site) => url.startsWith(site))
            const produce = () => {
              if (options.signal?.aborted) return
              if (n === -1) return deliver(response('<title>Acacia</title><p>Australian trees.</p>'))
              const child = options.path === '/pricing'
              const label = names[n] + (child ? ' prices' : ' home')
              const page = child
                ? '<p>Business tier AUD $' +
                  (20 + n) +
                  ' monthly. Billed annually.</p><p>' +
                  'An included benefit. '.repeat(24) +
                  '</p>'
                : '<nav><a href="/pricing">See pricing</a></nav><p>Home only for ' + names[n] + '.</p>'
              deliver(response('<title>' + label + '</title><main>' + page + '</main>'))
            }
            if (visited.length === 1) {
              first.resolve()
              void release.promise.then(produce)
            } else if (n === 5) {
              final.resolve()
              options.signal?.addEventListener('abort', () => paused.resolve())
            } else produce()
            return new EventEmitter()
          })

          app.use(express.json())
          app.use(
            '/api/web-search',
            (req, res, next) => {
              assert.equal(req.get('X-OpenDawn-Workspace'), 'test')
              res.set('X-OpenDawn-Workspace', 'test')
              events.push({ path: req.path, body: req.body })
              next()
            },
            api,
          )
          app.post('/accepted', (req, res) => {
            const reading = api.consumeResearch(req.body.token)
            if (!reading) return res.status(410).end()
            received.push({ reading, text: req.body.text, format: req.body.format })
            res.status(204).end()
          })
          app.get('/', (req, res) =>
            res
              .type('html')
              .send(
                '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="opendawn-workspace" content="test"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sources</title><style>' +
                  frame.css +
                  '</style></head><body data-flow="' +
                  (req.query.mode === 'goal' ? 'goal' : 'search') +
                  '" data-sites=\'' +
                  JSON.stringify(sites) +
                  '\'><main id="root"></main><script type="module" src="/ui.js"></script></body></html>',
              ),
          )
          app.get('/ui.js', (_, res) => res.type('application/javascript').send(frame.js))
          const server = app.listen(0, '127.0.0.1')
          await once(server, 'listening')
          t.after(() => {
            release.resolve()
            api.clearResearch()
            server.closeAllConnections()
            server.close()
          })
          const address = server.address()
          assert.ok(address && typeof address === 'object')
          const origin = 'http://127.0.0.1:' + address.port
          const browser = await engine.launch({ headless: true })
          t.after(() => browser.close())
          const context = await browser.newContext({
            viewport: { width: 320, height: 568 },
            reducedMotion: 'reduce',
          })
          const page = await context.newPage()
          page.setDefaultTimeout(9000)
          const issues: string[] = []
          page.on('pageerror', (error) => issues.push(error.message))
          await page.route('**/*', (route) => {
            const url = new URL(route.request().url())
            if (!['http:', 'https:'].includes(url.protocol) || url.origin === origin) return route.continue()
            issues.push(url.origin)
            return route.abort()
          })
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          const activate = async (name: string) => button(name).press('Enter')
          const title = (name: string) => page.getByRole('heading', { name, exact: true })
          const sitesBox = page.getByRole('textbox', { name: 'Starting addresses' })
          const check = (name: string) => page.getByRole('checkbox', { name: 'Share ' + name, exact: true })
          const inspect = async (tag: string) => {
            const wide = await page
              .locator('.opendawn-web-search, .opendawn-web-search :not(.sr-only, textarea, select, option)')
              .evaluateAll((els) =>
                els
                  .filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1)
                  .map((e) => [e.tagName, e.className, e.scrollWidth, e.clientWidth]),
              )
            assert.deepEqual(wide, [], tag)
            if (process.env.OPENDAWN_WEB_CAPTURE) {
              await page.screenshot({
                path: '.local/qa/webcompare/' + engine.name() + '-' + tag + '.png',
                animations: 'disabled',
              })
            }
            if (engine === chromium && process.env.OPENDAWN_WEB_AXE) {
              const { AxeBuilder } = await import('@axe-core/playwright')
              const scan = await new AxeBuilder({ page })
                .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
                .analyze()
              assert.deepEqual(
                scan.violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
                [],
                tag,
              )
            }
          }
          await page.goto(origin + '/?mode=goal')
          await sitesBox.waitFor()
          assert.equal(await sitesBox.inputValue(), sites.join('\n'))
          await sitesBox.fill('https://private.example.org/orders')
          assert.ok(await button('Review sites').isDisabled())
          await sitesBox.fill(sites.join('\n'))
          assert.ok(await button('Review sites').isEnabled())
          await page.getByRole('combobox', { name: 'Navigation' }).selectOption('pricing')
          await inspect('addresses')
          assert.equal(events.length, 0)
          await activate('Review sites')
          await title('Review destinations').waitFor()
          assert.equal(visited.length, 0)
          assert.equal(await page.locator('.ws-scope code').count(), 4)
          assert.deepEqual(events[0], { path: '/compare/plan', body: { urls: sites, focus: 'pricing' } })
          await inspect('preview')
          await button('Start reading').evaluate((node: HTMLButtonElement) => node.click())
          assert.equal(visited.length, 0)
          await activate('Start reading')
          await first.promise
          assert.match(await page.locator('.ws-progress').innerText(), /Reading https:\/\/cobalt\.example\.org\//)
          await activate('Take control')
          release.resolve()
          await title('You’re in control').waitFor()
          assert.deepEqual(visited, [sites[0]])
          assert.equal(await page.locator('.ws-itinerary .ws-quote').innerText(), 'Home only for Cobalt.')
          await inspect('manual')
          await activate('Skip ' + sites[5])
          await button('Hand back').waitFor()
          await activate('Read ' + sites[2])
          await button('Read ' + sites[2] + 'pricing').waitFor()
          assert.deepEqual(visited, [sites[0], sites[2]])
          await activate('Hand back')
          await title('Review evidence').waitFor()
          assert.equal(visited.length, 10)
          assert.equal(received.length, 0)
          assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 0)
          assert.equal(await page.getByRole('combobox', { name: 'Output' }).count(), 0)
          await page.getByText('Prepare a private project brief.', { exact: true }).waitFor()
          await page.getByText(/Demo provider/).waitFor()
          assert.equal(await page.locator('.ws-quote').count(), 10)
          await inspect('evidence')
          for (const label of names.slice(0, 5)) await check(label + ' prices').check()
          await check('Cobalt home').check()
          assert.ok(await check('Rose home').isDisabled())
          await check('Cobalt home').uncheck()
          await page.setViewportSize({ width: 1040, height: 820 })
          await page.evaluate(() => {
            document.documentElement.dataset.theme = 'dark'
          })
          await page.locator('.ws-review').evaluate((node) => node.scrollTo(0, 0))
          await inspect('selection')
          await page.locator('summary').first().click()
          await page.getByRole('region', { name: 'Excerpt from Cobalt prices' }).waitFor()
          await activate('Use 5 excerpts')
          await page.getByText('Closed', { exact: true }).waitFor()
          assert.equal(received[0].text, 'Prepare a private project brief.')
          assert.equal(received[0].format, undefined)
          assert.deepEqual(
            [received[0].reading, ...received[0].reading.sources!].map((s) => s.url),
            sites.slice(0, 5).map((site) => site + 'pricing'),
          )
          assert.doesNotMatch(JSON.stringify(received), /Home only|Jade/i)
          assert.doesNotMatch(JSON.stringify(events), /private project|business tier|Home only/i)

          // Add a search result to a direct comparison. The editor can be revisited
          // without losing the list, then Stop preserves only finished responses.
          await page.goto(origin + '/?mode=search')
          await activate('Search')
          await activate('Add Acacia to comparison')
          await activate('Compare sites (1)')
          assert.equal(await sitesBox.inputValue(), 'https://en.wikipedia.org/wiki/Acacia')
          await sitesBox.fill((await sitesBox.inputValue()) + '\n' + sites[5])
          await activate('Search results')
          assert.ok(await page.locator('.ws-input textarea').evaluate((el) => el === document.activeElement))
          await activate('Compare sites (2)')
          await sitesBox.waitFor()
          await inspect('two-sites')
          await activate('Review sites')
          await activate('Start reading')
          await final.promise
          await activate('Stop and review')
          await paused.promise
          await title('Review evidence').waitFor()
          assert.equal(await page.getByRole('checkbox').count(), 1)
          await check('Acacia').check()
          assert.equal(await page.getByRole('combobox', { name: 'Output' }).inputValue(), 'document')
          await activate('Send 1 excerpt')
          await page.getByText('Closed', { exact: true }).waitFor()
          assert.equal(received[1].format, 'document')
          assert.equal(received[1].reading.text, 'Australian trees.')
          assert.equal(received[1].reading.sources, undefined)
          assert.equal(visited.length, 12)
          await page.setViewportSize({ width: 320, height: 568 })
          await page.goto(origin + '/?mode=search')
          await activate('Compare sites')
          await activate('Find by name')
          const termList = page.getByRole('textbox', { name: 'Names or searches' })
          await termList.fill('Cobalt\ncobalt')
          assert.ok(await button('Review searches').isDisabled())
          await termList.fill('Cobalt\nAmber')
          await inspect('name-entry')
          const lookups = () =>
            events.filter((e) => e.path === '/' && (e.body as { provider?: string }).provider === 'wikidata')
          await activate('Review searches')
          await inspect('name-preview')
          await button('Search Wikidata').evaluate((node: HTMLButtonElement) => node.click())
          assert.equal(lookups().length, 0)
          await activate('Search Wikidata')
          await title('Choose addresses').waitFor({ timeout: 17000 })
          assert.deepEqual(
            lookups().map((row) => row.body),
            ['Cobalt', 'Amber'].map((query) => ({ provider: 'wikidata', query })),
          )
          assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 0)
          await inspect('name-matches')
          await page.getByRole('checkbox', { name: 'Add ' + sites[2] }).check()
          await activate('Add 1 site')
          assert.equal(await sitesBox.inputValue(), sites[2])
          // A person can stop a multi-name lookup in progress. Preserve
          // completed choices and the address already in the draft.
          await activate('Find by name')
          await page.getByRole('combobox', { name: 'Source' }).selectOption('wikipedia')
          await termList.fill('Acacia\nPause\nThird')
          await activate('Review searches')
          await activate('Search Wikipedia')
          await lookupStarted.promise
          await activate('Stop search')
          await lookupStopped.promise
          await title('Choose addresses').waitFor()
          assert.match(await page.getByRole('status').innerText(), /1 of 3 searches finished/)
          assert.doesNotMatch(JSON.stringify(events), /Third/)
          await page.getByRole('checkbox', { name: 'Add https://en.wikipedia.org/wiki/Acacia' }).check()
          await activate('Add 1 site')
          assert.equal(await sitesBox.inputValue(), sites[2] + '\nhttps://en.wikipedia.org/wiki/Acacia')
          assert.equal(visited.length, 12)
          assert.equal(received.length, 2)
          await page.keyboard.press('Escape')
          await page.getByText('Closed', { exact: true }).waitFor()
          assert.deepEqual(issues, [])
        },
      )
  },
)
