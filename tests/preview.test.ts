import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import express from 'express'
import { chromium } from 'playwright'
import { LocalPreview } from '../server/preview.ts'

const chromiumTest = { skip: process.getuid?.() === 0, timeout: 30_000 }

async function fixture(t: TestContext) {
  const previews = new LocalPreview()
  const app = express()
  const hits: string[] = []
  app.use(express.json({ limit: '5mb' }))
  app.use('/api/preview', previews.router)
  app.use('/probe', (req, res) => {
    hits.push(req.method)
    res.sendStatus(403)
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await previews.close()
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = 'http://127.0.0.1:' + address.port
  function post(path: string, body: unknown, token = '1') {
    return fetch(base + '/api/preview/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OpenDawn': token },
      body: JSON.stringify(body),
    })
  }
  return { app, base, hits, post }
}

test('preview requires a local JSON mutation, a bounded document and a matching session', async (t) => {
  const { base, post } = await fixture(t)
  const config = { html: '<p>Hello</p>', phone: false, reducedMotion: true }
  assert.equal((await fetch(base + '/api/preview/start')).status, 403)
  assert.equal((await post('start', config, '')).status, 403)
  assert.equal((await post('start', { ...config, html: 'x'.repeat(900001) })).status, 400)
  assert.equal((await post('start', { ...config, url: 'about:blank' })).status, 400)
  assert.equal((await post('frame', { id: 'stale', actions: [] })).status, 409)
  assert.equal((await post('close', { id: 'stale' })).status, 409)
})

test(
  'active preview refuses navigation commands, script evaluation, overlaps and stale requests',
  chromiumTest,
  async (t) => {
    const { post, base, hits } = await fixture(t)
    const args = {
      html: '<body onclick="location.href=\'' + base + '/probe\'">Navigation test</body>',
      phone: true,
      reducedMotion: true,
    }
    const opened = await post('start', args)
    assert.equal(opened.status, 200)
    const { id, frame } = await opened.json()
    assert.match(id, /^[a-f0-9-]+$/)
    assert.ok(frame.length > 200)
    assert.equal((await (await post('frame', { id, actions: [] })).json()).frame, undefined)
    assert.equal((await post('start', args)).status, 409)
    assert.equal((await post('frame', { id, actions: [{ kind: 'navigate', url: base }] })).status, 400)
    assert.equal((await post('frame', { id, actions: [{ kind: 'eval', text: '1' }] })).status, 400)
    assert.equal((await post('frame', { id, actions: Array(49).fill({ kind: 'key', key: 'Tab' }) })).status, 400)
    assert.equal((await post('close', { id: 'stale' })).status, 409)
    const nav = await post('frame', { id, actions: [{ kind: 'click', x: 30, y: 10 }] })
    assert.ok(nav.status === 400 || nav.status === 200)
    const closed = await post('close', { id })
    assert.ok(closed.status === 200 || closed.status === 409)
    assert.equal((await post('frame', { id, actions: [] })).status, 409)
    assert.deepEqual(hits, [])
  },
)

async function mount(app: express.Express, html: string) {
  const { build } = await import('vite')
  const entry = 'virtual:preview-fixture'
  const bundle = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: { write: false, assetsInlineLimit: 1e6, rolldownOptions: { input: entry } },
    plugins: [
      {
        name: 'fixture',
        resolveId(id) {
          if (id === entry) return id
        },
        load(id) {
          if (id !== entry) return
          return `
        import {createRoot} from 'react-dom/client'
        import {createElement as el, StrictMode, useState} from 'react'
        import {Provider} from '@radix-ui/react-tooltip'
        import '/src/styles.css'
        import {ArtifactPreview} from '/src/browser/ArtifactPreview.tsx'
        function Fixture(){
          const [kind,choose]=useState('page')
          const body=kind==='page'?${JSON.stringify(html)}:
          '<style>@keyframes spin {to{transform:rotate(360deg)}} div{animation:spin 8s infinite linear}</style><div>Animation</div>'
          return el('main',{},el('button',{onClick:()=>choose('motion')},'New revision'),
            el('section',{style:{height:'calc(100dvh - 32px)'}},el(ArtifactPreview,{title:'Demo',body,kind})))
        }
        createRoot(document.getElementById('root')).render(el(StrictMode,{},el(Provider,{},el(Fixture))))
        `
        },
      },
    ],
  })
  if (!('output' in bundle)) throw new Error('No preview bundle.')
  const js = bundle.output.find((f) => f.type === 'chunk' && f.isEntry)
  const css = bundle.output.find((f) => f.type === 'asset' && f.fileName.endsWith('.css'))
  assert.ok(js?.type === 'chunk' && css?.type === 'asset')
  app.get('/fixture.js', (_req, res) => res.type('js').send(js.code))
  app.get('/', (_req, res) => {
    res.set(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; frame-src 'self' blob:; base-uri 'none'; form-action 'self'",
    )
    res.type('html').send(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>${css.source}</style><div id="root"></div><script type="module" src="/fixture.js"></script>`)
  })
}

test(
  'React preview keeps scripts out of the host, allows isolated interaction and discards it on revision changes',
  chromiumTest,
  async (t) => {
    const { app, base, hits, post } = await fixture(t)
    // All resource probes point only at the synthetic loopback server.
    await mount(
      app,
      `<!doctype html><html><head>
    <title>Fixture</title>
    <link rel="stylesheet" href="${base}/probe">
    <style>body{background:rgb(25,49,70);margin:0;color:white;min-height:100vh} .photo{background-image:url("${base}/probe")}</style>
  </head><body>
    <div class="photo">Offline demo</div>
    <a target="_top" href="${base}/probe">Blocked link</a>
    <img src="${base}/probe" onerror="parent.document.body.textContent='escaped'">
    <form action="${base}/probe"><input type="file"></form>
    <script>
      const ok=window.origin==='null'&&window.parent===window&&navigator.onLine===false&&
        !window.RTCPeerConnection&&!window.WebTransport&&!window.WebSocket
      fetch('${base}/probe').catch(()=>{})
      if(ok) document.body.style.background='red'
      let dragged=false
      document.addEventListener('mousemove',e=>{if(e.buttons===1)dragged=true})
      document.body.onclick=()=>document.body.style.background=dragged?'red':'lime'
      document.addEventListener('keydown',()=>document.body.style.background='blue')
    </script></body></html>`,
    )
    const browser = await chromium.launch({ headless: true, chromiumSandbox: true })
    t.after(() => browser.close())
    const tab = await browser.newPage({ viewport: { width: 1024, height: 800 } })
    tab.setDefaultTimeout(6500)
    const errors: string[] = []
    tab.on('pageerror', (err) => errors.push(err.message))
    const starts: string[] = []
    tab.on('request', (req) => {
      if (req.url().endsWith('/preview/start')) starts.push(req.url())
    })
    await tab.route('**/*', (route) =>
      new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
    )
    await tab.goto(base)
    const button = (name: string) => tab.getByRole('button', { name, exact: true })
    const frame = tab.frameLocator('iframe')
    await frame.getByText('Offline demo').waitFor()
    assert.equal(await tab.locator('iframe').getAttribute('sandbox'), '')
    assert.equal(await frame.locator('script,link,[href],[onerror],form,img[src]').count(), 0)
    assert.ok(await frame.locator('input').isDisabled())
    assert.equal(
      await frame.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor),
      'rgb(25, 49, 70)',
    )
    assert.equal(await frame.locator('body').evaluate(() => window.origin), 'null')
    await frame.getByText('Blocked link').click()
    assert.deepEqual(hits, [])
    await button('Run').click()
    await button('Cancel').click()
    assert.equal(starts.length, 0)
    await button('Run').click()
    const started = tab.waitForResponse((res) => res.url().endsWith('/preview/start'))
    await button('Run offline').click()
    const { id } = await (await started).json()
    const image = tab.locator('.dp-stage img')
    await image.waitFor()
    assert.equal(await tab.locator('iframe').count(), 0)
    const color = (index: number) =>
      tab.waitForFunction((component) => {
        const image = document.querySelector<HTMLImageElement>('.dp-stage img')
        if (!image?.complete || !image.naturalWidth) return false
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(image, 300, 300, 1, 1, 0, 0, 1, 1)
        const data = ctx.getImageData(0, 0, 1, 1).data
        return data[component] > 230 && data[(component + 1) % 3] < 25
      }, index)
    await color(0)
    await image.click()
    await color(1)
    await tab.keyboard.press('ArrowDown')
    await color(2)
    const box = await image.boundingBox()
    assert.ok(box)
    await tab.mouse.move(box.x + 80, box.y + 130)
    await tab.mouse.down()
    await tab.mouse.move(box.x + 190, box.y + 130)
    await tab.mouse.up()
    await color(0)
    await button('Preview on phone').click()
    await tab.waitForFunction(
      () => document.querySelector<HTMLImageElement>('.dp-stage img')?.naturalWidth === 390,
    )
    await tab.setViewportSize({ width: 375, height: 740 })
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth), 375)
    const closed = tab.waitForResponse((res) => res.url().endsWith('/preview/close'))
    await button('New revision').click()
    await closed
    await frame.getByText('Animation').waitFor()
    await button('Replay animation').click()
    await frame.getByText('Animation').waitFor()
    assert.equal(await frame.locator('div').evaluate((el) => getComputedStyle(el).animationName), 'spin')
    assert.equal(await button('Run').count(), 0)
    assert.equal((await post('frame', { id, actions: [] })).status, 409)
    assert.equal(starts.length, 1)
    assert.equal(tab.url(), base + '/')
    assert.deepEqual(hits, [])
    assert.deepEqual(errors, [])
  },
)
