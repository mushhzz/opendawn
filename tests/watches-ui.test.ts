import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { webkit } from 'playwright'

/** Bundle just the panel and an in-memory workspace mock. No app server,
 * network, production output or saved workspace is involved. */
async function fixture() {
  const { build } = await import('vite')
  const entry = 'virtual:watch-panel-test'
  const context = 'virtual:watch-context-test'
  const result = await build({
    mode: 'test',
    envDir: false,
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: {
      write: false,
      cssCodeSplit: false,
      assetsInlineLimit: 1_000_000,
      rolldownOptions: { input: entry, output: { format: 'iife' } },
    },
    plugins: [
      {
        name: 'watch-panel-test',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === entry) return entry
          if (id === '../workspace.tsx' && importer?.endsWith('/watches/WatchesPanel.tsx')) return context
        },
        load(id) {
          if (id === entry)
            return `
          import { createRoot } from 'react-dom/client'
          import { createElement as h, StrictMode } from 'react'
          import { WatchesPanel } from '/src/watches/WatchesPanel.tsx'
          import '/src/styles.css'
          import '/src/tasks.css'
          createRoot(document.getElementById('root')).render(h(StrictMode, {}, h(WatchesPanel)))
        `
          if (id !== context) return
          return `
          const channel = { id: 'finance', title: 'Financing' }
          const data = {
            settings: { timezone: 'Australia/Melbourne', history: false },
            channels: [channel], revision: 7,
            messages: [{ id: 'original', channel: channel.id, text: 'When the supplier replies, prepare a reply.' }],
          }
          const at = Date.parse('2026-12-17T01:00:00Z')
          let view = {
            id: 'abcd1234', title: 'Next reply in Gmail', channel: channel.id, origin: 'original',
            status: 'watching', condition: 'reply', output: 'draft', sourceId: 'one-source', revision: 1,
            createdAt: at, deadline: at + 86400000, checkedAt: at, nextCheck: at + 600000, diagnostic: 'baseline',
          }
          const log = (name, value) => {
            const item = document.createElement('li')
            item.textContent = name + ' ' + JSON.stringify(value)
            document.querySelector('ul').appendChild(item)
          }
          export async function request(path, body, method, signal) {
            if (path !== '/watches?channel=finance' || method !== 'GET' || body || !signal) throw Error('scope')
            return [view]
          }
          export const useApp = () => ({
            channel, data, notice: () => {}, go: (v) => log('go', v), open: (v) => log('open', v),
            confirm(title, description, label, action) {
              const button = document.createElement('button')
              button.textContent = 'Confirm cancellation'
              button.onclick = () => { button.remove(); action() }
              document.body.appendChild(button)
            },
            async mutate(path, body) {
              if (path !== '/watches/' + view.id || body.revision !== view.revision) throw Error('stale control')
              log('change', body)
              const status = { pause:'paused', resume:'watching', cancel:'cancelled' }[body.action]
              view = { ...view, status, diagnostic:status === 'watching' ? 'baseline' : status, revision:view.revision + 1 }
              return view
            }
          })
        `
        },
      },
    ],
  })
  assert.ok('output' in result)
  const js = result.output.find((file) => file.type === 'chunk' && file.isEntry)
  const css = result.output.find((file) => file.type === 'asset' && file.fileName.endsWith('.css'))
  assert.ok(js?.type === 'chunk' && css?.type === 'asset')
  return { js: js.code, css: String(css.source) }
}

test(
  'Tasks shows scoped watch details, source links and revision-checked controls in a narrow panel',
  { skip: !existsSync(webkit.executablePath()), timeout: 30_000 },
  async (t) => {
    const frame = await fixture()
    const browser = await webkit.launch({ headless: true })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 340, height: 820 }, reducedMotion: 'reduce' })
    page.setDefaultTimeout(4500)
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', (route) => {
      errors.push(route.request().url())
      return route.abort()
    })
    await page.setContent(
      '<main class="tasks-panel" style="width:240px"><div id="root" class="task-list"></div></main><ul hidden></ul>',
    )
    await page.addStyleTag({ content: frame.css })
    await page.addScriptTag({ content: frame.js })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const row = page.getByRole('button', { name: /Next reply in Gmail/ })
    await row.click().catch(async (error) => {
      assert.deepEqual(errors, [])
      assert.fail(String(error) + ' · ' + (await page.locator('main').innerHTML()))
    })
    assert.equal(await row.getAttribute('aria-expanded'), 'true')
    await page.getByText('Last verified').waitFor()
    await page.getByText('Draft a reply for review').waitFor()
    const panel = page.getByRole('region', { name: 'Watches' })
    assert.equal(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), true)
    await button('Source').click()
    await button('Request').click()
    await button('Pause').click()
    await button('Resume').click()
    await button('Pause').waitFor()
    await button('Cancel watch').click()
    assert.equal((await page.locator('li').allTextContents()).length, 4)
    await button('Confirm cancellation').click()
    await page.getByRole('button', { name: /Recently closed/ }).click()
    await page.getByText('Cancelled', { exact: true }).waitFor()
    assert.equal(await button('Resume').count(), 0)
    assert.deepEqual(await page.locator('li').allTextContents(), [
      'open {"name":"source","id":"one-source"}',
      'go {"view":"chat","channel":"finance","anchor":"original"}',
      'change {"action":"pause","revision":1}',
      'change {"action":"resume","revision":2}',
      'change {"action":"cancel","revision":3}',
    ])
    assert.deepEqual(errors, [])
  },
)
