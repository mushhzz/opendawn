import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import test from 'node:test'
import express from 'express'
import { unzipSync } from 'fflate'
import { chromium, webkit, type Browser, type Page } from 'playwright'
import { searchRouter } from '../server/browser/search.ts'
import type { BrowserReading } from '../shared/browser.ts'
import { parseTabFile, type TabSelection } from '../shared/browser-transfer.ts'

const folder = resolve('browser-extension')
const assets = ['capture.js', 'icon.png', 'manifest.json', 'popup.css', 'popup.html', 'popup.js']
const manifest = JSON.parse(await readFile(resolve(folder, 'manifest.json'), 'utf8'))
const { captureSelection } = (await import(new URL('../browser-extension/capture.js', import.meta.url).href)) as {
  captureSelection: (labels: boolean) => TabSelection | { error: string }
}
const studio = 'https://studio.example.org/'
const sample = {
  format: 'opendawn-tab-v1',
  url: studio,
  title: 'Fictional studio',
  text: 'New catalog.\nSample copy.',
  labels: ['Release notes', 'Portfolio'],
}
const fixture = `<!doctype html><html lang="en"><title>Fictional studio</title><body>
<article id="excerpt"><p>New <strong>catalog.</strong></p><span hidden>hidden sample</span>
<span aria-hidden="true">ignored</span><span style="opacity:0">faded</span>
<span style="color:transparent">concealed</span><span style="filter:opacity(0)">invisible</span>
<input value="form secret"><textarea>private textarea</textarea>
<span contenteditable="true">draft notes</span><p>Sample copy.</p></article>
<nav><a href="/versions?key=hidden#private">Release notes</a>
<a hidden href="/secret">Hidden link</a><a href="#user">My email</a>
<a href="/work#selected">Portfolio</a><a href="/signout">Sign out</a></nav>
<form><span id="form">Form selection</span></form><div id="off" style="position:absolute;left:3000px">Hidden text</div>
<div id="outside">Only this part</div><input type="password" hidden id="password">
</body></html>`

test('unpacked MV3 has no site, background, storage or clipboard permissions', () => {
  assert.equal(manifest.manifest_version, 3)
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting'])
  assert.equal(manifest.incognito, 'not_allowed')
  assert.deepEqual(Object.keys(manifest).sort(), [
    'action',
    'content_security_policy',
    'description',
    'icons',
    'incognito',
    'manifest_version',
    'name',
    'permissions',
    'version',
  ])
  assert.match(manifest.content_security_policy.extension_pages, /connect-src 'none'/)
  assert.equal(manifest.action.default_popup, 'popup.html')
})

async function inspect(page: Page, tag: string) {
  const wide = await page
    .locator('body,body :not(.sr-only,textarea,input,select,option,script,style)')
    .evaluateAll((els) =>
      els
        .filter((e) => e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1)
        .map((e) => [e.tagName, e.className, e.scrollWidth, e.clientWidth]),
    )
  assert.deepEqual(wide, [], tag)
  const name = page.context().browser()?.browserType().name()
  if (process.env.OPENDAWN_WEB_CAPTURE)
    await page.screenshot({ path: '.local/qa/webtab/' + name + '-' + tag + '.png', animations: 'disabled' })
  if (process.env.OPENDAWN_WEB_AXE && name === 'chromium') {
    const { AxeBuilder } = await import('@axe-core/playwright')
    const report = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    assert.deepEqual(
      report.violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
      [],
      tag,
    )
  }
}

async function select(page: Page, selector: string) {
  await page.locator(selector).evaluate((node) => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const range = document.createRange()
    range.selectNodeContents(node)
    const selected = window.getSelection()!
    selected.removeAllRanges()
    selected.addRange(range)
  })
}

// The extension's page reader runs in a disposable synthetic tab. Simulate
// the activeTab grant and clipboard inside a distinct local popup document.
// No browser profile, actual toolbar, account or system clipboard is used.
async function exportSelection(browser: Browser, origin: string, problems: string[]) {
  const tab = await browser.newPage({ viewport: { width: 1000, height: 640 } })
  tab.setDefaultTimeout(8000)
  await tab.route('**/*', (r) => {
    if (
      r.request().isNavigationRequest() &&
      (r.request().url().startsWith(studio) || r.request().url() === 'http://127.0.0.1/')
    )
      return r.fulfill({ contentType: 'text/html', body: fixture })
    problems.push(r.request().url())
    return r.abort()
  })
  await tab.goto('http://127.0.0.1/')
  await select(tab, '#excerpt')
  assert.ok('error' in (await tab.evaluate(captureSelection, false)))
  await tab.goto(studio + 's/private?token=removed#session')
  assert.ok('error' in (await tab.evaluate(captureSelection, true)))
  for (const selector of ['#form', '[contenteditable]', '#off']) {
    await select(tab, selector)
    assert.ok('error' in (await tab.evaluate(captureSelection, true)), selector)
  }
  await tab.locator('#outside').evaluate((node) => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const text = node.firstChild!
    window.getSelection()!.setBaseAndExtent(text, 5, text, 9)
  })
  assert.deepEqual(await tab.evaluate(captureSelection, false), { ...sample, text: 'this', labels: [] })
  await select(tab, '#excerpt')
  await tab.locator('#password').evaluate((el) => el.removeAttribute('hidden'))
  assert.ok('error' in (await tab.evaluate(captureSelection, true)))
  await tab.locator('#password').evaluate((el) => el.setAttribute('hidden', ''))
  assert.deepEqual(await tab.evaluate(captureSelection, false), { ...sample, labels: [] })
  const popupContext = await browser.newContext({ viewport: { width: 357, height: 600 } })
  const popup = await popupContext.newPage()
  popup.setDefaultTimeout(12000)
  popup.on('pageerror', (error) => problems.push(error.message))
  await popup.route('**/*', (r) => {
    if (
      r
        .request()
        .url()
        .startsWith(origin + '/extension/')
    )
      return r.continue()
    problems.push(r.request().url())
    return r.abort()
  })
  const calls: unknown[] = []
  let copied = ''
  await popup.exposeFunction('readSynthetic', async (args: { labels: boolean }) => {
    calls.push(args)
    return tab.evaluate(captureSelection, args.labels)
  })
  await popup.exposeFunction('writeSynthetic', (s: string) => {
    copied = s
  })
  await popup.addInitScript(() => {
    const host = globalThis as typeof globalThis & {
      chrome?: object
      readSynthetic: (input: object) => Promise<unknown>
      writeSynthetic: (s: string) => Promise<void>
    }
    Object.assign((host.chrome ??= {}), {
      tabs: {
        query: async (options: { active: boolean; currentWindow: boolean }) =>
          options.active && options.currentWindow ? [{ id: 7 }] : [],
      },
      scripting: {
        executeScript: async ({
          target,
          world,
          args,
          func,
        }: {
          target: object
          world: string
          args: boolean[]
          func: Function
        }) => {
          return [
            {
              frameId: 0,
              result: await host.readSynthetic({ target, world, labels: args[0], method: func.name }),
            },
          ]
        },
      },
    })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: host.writeSynthetic } })
  })
  await popup.goto(origin + '/extension/popup.html')
  const inspectButton = popup.locator('#inspect')
  await inspectButton.evaluate((node) => (node as HTMLElement).click())
  assert.deepEqual(calls, [])
  await inspect(popup, 'popup-start')
  await popup.locator('#include').check()
  await inspectButton.click()
  await popup.locator('#review').waitFor()
  assert.deepEqual(calls, [
    { target: { tabId: 7, frameIds: [0] }, world: 'ISOLATED', labels: true, method: 'captureSelection' },
  ])
  assert.equal(await popup.locator('#site').textContent(), studio)
  assert.equal(await popup.locator('#selection').inputValue(), sample.text)
  assert.equal(await popup.locator('#choices input:checked').count(), 0)
  assert.equal(await popup.locator('#choices input').count(), 2)
  await popup.locator('#name').fill('token=do-not-copy')
  assert.equal(await popup.locator('#save').isEnabled(), false)
  assert.equal(await popup.locator('#copy').isEnabled(), false)
  await popup.locator('#name').fill(sample.title)
  await popup.getByLabel('Release notes').check()
  await popup.locator('#copy').click()
  await popup.getByRole('status').waitFor()
  assert.deepEqual(parseTabFile(copied), { ...sample, labels: ['Release notes'] })
  await popup.getByLabel('Portfolio').check()
  await inspect(popup, 'popup-review')
  const [download] = await Promise.all([popup.waitForEvent('download'), popup.locator('#save').click()])
  assert.equal(download.suggestedFilename(), 'opendawn-selection.json')
  const content = await readFile(await download.path())
  assert.deepEqual(parseTabFile(content.toString()), sample)
  await popup.locator('#back').click()
  assert.equal(await popup.locator('#selection').inputValue(), '')
  assert.equal(await popup.locator('#include').isChecked(), false)
  await popupContext.close()
  await tab.close()
  return content
}

async function bundle() {
  const { build } = await import('vite')
  const entry = 'virtual:tab-transfer'
  const generated = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: { write: false, assetsInlineLimit: 1_000_000, rolldownOptions: { input: entry } },
    plugins: [
      {
        name: 'tab-transfer-test',
        resolveId(id) {
          if (id === entry) return entry
        },
        load(id) {
          if (id !== entry) return
          return `import {createRoot} from 'react-dom/client';
      import {createElement as h, StrictMode, useState} from 'react';
      import '/src/styles.css';
      import {WebSearch} from '/src/browser/WebSearch.tsx';
      const goal=location.search==='?goal', online=goal||location.search==='?online';
      const recipients=online?[{provider:'codex',model:'fictional-review'},{provider:'claude',model:'fictional-author'}]:[{provider:'ollama',model:'fictional:1b'}];
      function Screen(){
        const [closed,close]=useState(false)
        return closed?h('output',{},'Closed'):h(WebSearch,{initialTab:!goal,goalMode:goal,initialRequest:goal?'Summarize our reference':undefined,onClose:()=>close(true),recipients,online,
        onResearch:async(token,text,format)=>(await fetch('/consume',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,text,format})})).ok})
      }
      createRoot(document.getElementById('root')).render(h(StrictMode,{},h(Screen)))`
        },
      },
    ],
  })
  assert.ok('output' in generated)
  const js = generated.output.find((file) => file.type === 'chunk' && file.isEntry)
  const css = generated.output.find((file) => file.type === 'asset' && file.fileName.endsWith('.css'))
  assert.ok(js?.type === 'chunk' && css?.type === 'asset')
  return { js: js.code, css: css.source }
}

test(
  'reviewed handoff from a temporary tab through the local popup, app and real review API',
  {
    timeout: 150_000,
    skip: process.getuid?.() === 0,
  },
  async (t) => {
    const frame = await bundle()
    for (const engine of [chromium, webkit])
      await t.test(
        engine.name(),
        {
          skip:
            engine === webkit && !existsSync(webkit.executablePath())
              ? 'Install Playwright WebKit for this dialog test.'
              : false,
        },
        async (t) => {
          const browser = await engine.launch({ headless: true, chromiumSandbox: true })
          t.after(() => browser.close())
          const router = searchRouter(),
            problems: string[] = [],
            approved: { reading: BrowserReading; text: string; format?: string }[] = []
          const requests: { path: string; body: unknown }[] = []
          const app = express().use(express.json())
          app.use(
            '/extension',
            (_req, res, next) => {
              res.set('Content-Security-Policy', manifest.content_security_policy.extension_pages)
              next()
            },
            express.static(folder),
          )
          app.get('/', (_req, res) =>
            res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Share</title>
      <meta name="opendawn-workspace" content="test"><style>${frame.css}</style></head><body><main id="root"></main><script type="module" src="/ui.js"></script></body></html>`),
          )
          app.get('/ui.js', (_req, res) => res.type('js').send(frame.js))
          app.use(
            '/api/web-search',
            (req, res, next) => {
              if (req.get('X-OpenDawn-Workspace') !== 'test' || req.headers.referer || req.headers.cookie)
                problems.push('unexpected review headers')
              requests.push({ path: req.path, body: req.body })
              res.set('X-OpenDawn-Workspace', 'test')
              next()
            },
            router,
          )
          app.post('/consume', (req, res) => {
            const reading = router.consumeResearch(req.body.token)
            if (!reading) return res.sendStatus(400)
            approved.push({ reading, text: req.body.text, format: req.body.format })
            res.sendStatus(204)
          })
          const server = app.listen(0, '127.0.0.1')
          await once(server, 'listening')
          t.after(() => {
            router.clearResearch()
            server.closeAllConnections()
            server.close()
          })
          const address = server.address()
          assert.ok(address && typeof address === 'object')
          const origin = 'http://127.0.0.1:' + address.port
          const bytes = await exportSelection(browser, origin, problems)
          assert.equal(problems.length, 0, problems.join(', '))
          const appContext = await browser.newContext({
            viewport: { width: 320, height: 568 },
            reducedMotion: 'reduce',
          })
          const page = await appContext.newPage()
          page.setDefaultTimeout(12000)
          page.on('pageerror', (err) => problems.push(err.message))
          await page.route('**/*', (r) => {
            const url = new URL(r.request().url())
            if (url.origin === origin) return r.continue()
            problems.push(url.origin)
            return r.abort()
          })
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          const pack = page.getByLabel('Selection from extension')
          const file = page.locator('input[type="file"]')
          const review = button('Review selection')
          const send = button('Send to chat')
          const consent = page.getByRole('checkbox', {
            name: /I agree to send this selection online to Codex · fictional-review and Claude Code · fictional-author/,
          })
          await page.goto(origin)
          await pack.waitFor()
          await inspect(page, 'narrow')
          await page.getByText('Get the extension', { exact: true }).click()
          const [archive] = await Promise.all([
            page.waitForEvent('download'),
            button('Download extension').click(),
          ])
          assert.equal(archive.suggestedFilename(), 'OpenDawn-Share.zip')
          const entries = unzipSync(await readFile(await archive.path()))
          assert.deepEqual(Object.keys(entries).sort(), assets)
          for (const name of assets)
            assert.deepEqual(Buffer.from(entries[name]), await readFile(resolve(folder, name)), name)
          await file.setInputFiles({
            name: 'bad.json',
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify({ ...sample, url: studio + 'private?bad=1' })),
          })
          await page.getByRole('alert').waitFor()
          assert.equal(await review.isEnabled(), false)
          await file.setInputFiles({ name: 'opendawn-selection.json', mimeType: 'application/json', buffer: bytes })
          await page.waitForFunction(() => !!document.querySelector<HTMLTextAreaElement>('textarea')?.value)
          await review.evaluate((el) => (el as HTMLButtonElement).click())
          assert.equal(requests.length, 0)
          await review.press('Enter')
          await send.waitFor()
          assert.deepEqual(requests, [{ path: '/tab/review', body: sample }])
          assert.equal(approved.length, 0)
          assert.equal(await page.getByRole('region', { name: 'Selected tab text' }).textContent(), sample.text)
          await page.getByText('Shared tab selection · Fictional studio', { exact: true }).waitFor()
          assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 0)
          await page.getByLabel('Release notes').check()
          await inspect(page, 'narrow-review')
          await send.press('Enter')
          await page.getByText('Closed', { exact: true }).waitFor()
          assert.equal(approved[0].format, 'chat')
          assert.equal(approved[0].reading.tabConsent, 'local')
          assert.deepEqual(approved[0].reading.tabRecipients, [])
          assert.equal(approved[0].reading.text, sample.text + '\n\nVisible link labels\n• Release notes')
          assert.equal(approved[0].reading.url, studio)
          await page.setViewportSize({ width: 1040, height: 840 })
          await page.goto(origin + '/?online')
          await page.getByText('Paste text', { exact: true }).click()
          const addressField = page.getByLabel('Site address')
          await addressField.fill(studio + 'account/notes?token=removed#selection')
          await page.getByLabel('Page title').fill('A public reference')
          assert.equal(await addressField.inputValue(), studio)
          await page.getByLabel('Selected text').fill('Plain text only.')
          await review.click()
          await consent.waitFor()
          assert.equal(await send.isEnabled(), false)
          await consent.check()
          assert.ok(await send.isEnabled())
          await page.getByLabel('Your request').fill('Revised request')
          assert.equal(await consent.isChecked(), false)
          await consent.check()
          await button('Edit selection').click()
          await review.click()
          await consent.waitFor()
          assert.equal(await send.isEnabled(), false)
          assert.equal(approved.length, 1)
          await page.keyboard.press('Escape')
          await page.getByText('Closed', { exact: true }).waitFor()
          assert.equal(approved.length, 1)
          await page.goto(origin + '/?goal')
          await button('Share a tab').click()
          await pack.fill(bytes.toString())
          await review.click()
          const use = button('Use in plan')
          await consent.check()
          assert.ok(await use.isEnabled())
          await page.getByLabel('Portfolio').check()
          assert.equal(await use.isEnabled(), false)
          await consent.check()
          await inspect(page, 'plan')
          await use.click()
          await page.getByText('Closed', { exact: true }).waitFor()
          assert.equal(approved.length, 2)
          assert.equal(approved[1].format, undefined)
          assert.equal(approved[1].text, 'Summarize our reference')
          assert.equal(approved[1].reading.tabConsent, 'online')
          assert.deepEqual(approved[1].reading.tabRecipients, [
            { provider: 'codex', model: 'fictional-review' },
            { provider: 'claude', model: 'fictional-author' },
          ])
          assert.equal(approved[1].reading.text, sample.text + '\n\nVisible link labels\n• Portfolio')
          assert.doesNotMatch(
            JSON.stringify(requests),
            /token=removed|#selection|account\/notes|private\?bad|hidden sample/,
          )
          assert.deepEqual(problems, [])
        },
      )
  },
)
