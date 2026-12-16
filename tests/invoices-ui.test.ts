import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { application, listen } from '../server/app.ts'
import { headings, parseInvoices } from '../src/plugins/invoiceData.ts'
import type { Approval } from '../shared/app.ts'
import { quickBooksFile, docusignFile } from './report-fixtures.ts'

async function bundle() {
  const { build } = await import('vite')
  const entry = 'virtual:invoice-fixture'
  const result = await build({
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: { write: false, assetsInlineLimit: 1_000_000, rolldownOptions: { input: entry } },
    plugins: [
      {
        name: 'invoice-fixture',
        resolveId(id) {
          if (id === entry) return entry
        },
        load(id) {
          if (id !== entry) return
          return `
        import {createRoot} from 'react-dom/client'
        import {createElement as h, StrictMode} from 'react'
        import {Provider} from '@radix-ui/react-tooltip'
        import {WorkspaceProvider,useApp} from '/src/workspace.tsx'
        import '/src/styles.css'
        import {Plugins,Review} from '/src/plugins/index.tsx'
        function Screen(){
          const {open,overlay,data}=useApp()
          return h('main',{},
            h('button',{onClick:()=>open({name:'plugins'})},'Show plugins'),
            h('button',{onClick:()=>open({name:'plugins',id:'invoices'})},'Open invoices'),
            ...data.approvals.map(a=>h('button',{key:a.id,onClick:()=>open({name:'review',id:a.id})},'Edit '+a.action.subject)),
            overlay?.name==='plugins'?h(Plugins,{...overlay,key:"plugins"}):overlay?.name==='review'?h(Review,{...overlay,key:"review"}):null)
        }
        createRoot(document.getElementById('root')).render(h(StrictMode,{},h(Provider,{},h(WorkspaceProvider,{},h(Screen)))))
      `
        },
      },
    ],
  })
  assert.ok('output' in result)
  const js = result.output.find((f) => f.type === 'chunk' && f.isEntry)
  const css = result.output.find((f) => f.type === 'asset' && f.fileName.endsWith('.css'))
  assert.ok(js?.type === 'chunk' && css?.type === 'asset')
  return { js: js.code, css: css.source }
}

test(
  'invoice plugin keeps raw CSV in memory and saves only individually reviewed local email drafts',
  { skip: process.getuid?.() === 0, timeout: 100_000 },
  async (t) => {
    const frame = await bundle()
    const dir = mkdtempSync(join(tmpdir(), 'opendawn-invoice-ui-'))
    const local = await application({ dir, worker: false })
    t.after(async () => {
      await local.close()
      rmSync(dir, { recursive: true, force: true })
    })
    const origin = await listen(local.server)
    const browser = await chromium.launch({ headless: true, chromiumSandbox: true })
    t.after(() => browser.close())
    const page = await browser.newPage({
      viewport: { width: 1280, height: 890 },
      reducedMotion: 'reduce',
      acceptDownloads: true,
    })
    page.setDefaultTimeout(5500)
    const unexpected: string[] = []
    const drafts: Approval['action'][] = []
    let stripe = 'disabled'
    let calls = 0
    let partialFailure = false
    page.on('pageerror', (error) => unexpected.push(error.message))
    await page.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== origin) {
        unexpected.push(request.url())
        return route.abort()
      }
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body:
            '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>' +
            frame.css +
            '</style><div id="root"></div><script type="module" src="/fixture.js"></script>',
        })
      if (url.pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: frame.js })
      if (url.pathname === '/api/invoices') return route.fulfill({ json: { stripe } })
      if (url.pathname === '/api/invoices/stripe') {
        assert.equal(request.method(), 'POST')
        assert.deepEqual(Object.keys(request.postDataJSON()), ['timeZone'])
        calls++
        const zone = request.postDataJSON().timeZone
        const batch = parseInvoices(
          headings.join(',') +
            '\nSTR-1,Fern,fern@example.org,USD,7.50,2020-01-01,open\nSTR-2,Automatic,auto@example.org,USD,25,,open',
          zone,
        )
        batch.items[1].automatic = true
        return route.fulfill({ json: { ...batch, source: 'stripe', mode: 'test' } })
      }
      if (request.method() !== 'GET') {
        const body = request.postDataJSON()
        if (
          url.pathname !== '/api/approvals' ||
          request.method() !== 'POST' ||
          body?.action?.type !== 'draft_email'
        ) {
          unexpected.push(request.url())
          return route.abort()
        }
        drafts.push(body.action)
        if (partialFailure && drafts.length === 4)
          return route.fulfill({ status: 502, json: { error: 'Uncertain result' } })
      }
      return route.continue()
    })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const invoice = (id: string) => page.getByRole('checkbox', { name: 'Select invoice ' + id, exact: true })
    const dialog = page.getByRole('dialog')
    const fits = async (name: string) => {
      const problem = await dialog.evaluate((el) =>
        Array.from([el, ...el.querySelectorAll('.di-records,.di-tools,.di-actions,.di-choose,.di-review')])
          .filter((o) => o.scrollWidth > o.clientWidth + 1)
          .map((o) => o.className),
      )
      assert.deepEqual(problem, [], name)
    }
    const upload = async (rows: string[]) =>
      page.locator('input[type="file"]').setInputFiles({
        name: 'local-test.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from([headings.join(',') + ',private_note', ...rows].join('\r\n')),
      })
    const rows = [
      'B-1,Maple Studio,studio@example.org,AUD,1205.33,2020-01-01,partially paid,private invoice note',
      'B-2,Paper Shop,shop@example.org,JPY,20000,2020-01-03,open,private invoice note',
      'B-3,North Press,bad-email,AUD,89.00,2020-01-03,open,private invoice note',
      'B-4,Fern Press,office@example.org,AUD,300.00,2099-01-01,open,private invoice note',
      'B-5,Paid,paid@example.org,AUD,0,2020-01-01,paid,private invoice note',
    ]
    await page.goto(origin)
    await button('Show plugins').click()
    await button('Search plugins').click()
    await page.getByRole('textbox', { name: 'Search plugins' }).fill('Stripe')
    await page.locator('.dp-directory').getByText('Unpaid invoices', { exact: true }).click()
    await page.getByText(/Stripe is off in local-only mode/).waitFor()
    await fits('setup')
    const download = page.waitForEvent('download')
    await button('Download sample CSV').click()
    const sample = await download
    const file = join(dir, 'example.csv')
    await sample.saveAs(file)
    assert.equal(sample.suggestedFilename(), 'sample-invoices.csv')
    assert.equal(parseInvoices(readFileSync(file, 'utf8'), 'UTC').items.length, 3)
    await button('Try sample data').click()
    await button('Overdue (2)').waitFor()
    await button('Choose another source').click()
    await upload(rows)
    await button('All unpaid (4)').waitFor()
    assert.equal(calls, 0)
    assert.equal(drafts.length, 0)
    assert.equal(local.store.all('approvals').length, 0)
    assert.equal(await invoice('B-3').isDisabled(), true)
    assert.equal(await invoice('B-5').count(), 0)
    await page.getByText('AUD 1,205.33', { exact: true }).waitFor()
    await page.getByText('JPY 20,000', { exact: true }).waitFor()
    await fits('records')
    await button('Overdue (3)').click()
    assert.equal(await invoice('B-4').count(), 0)
    await page.getByRole('checkbox', { name: /Select up to/ }).check()
    await button('Review 2 reminders').click()
    await page.getByText('Payment reminder for invoice B-1', { exact: true }).waitFor()
    await page.getByText('Payment reminder for invoice B-2', { exact: true }).waitFor()
    assert.equal(drafts.length, 0)
    await fits('review')
    await button('Back to invoices').click()
    assert.equal(await invoice('B-2').isChecked(), true)
    await button('Review 2 reminders').click()
    await button('Save 2 drafts in chat').click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(drafts.length, 2)
    assert.ok(drafts.every((action) => action.type === 'draft_email' && action.to.length === 1))
    assert.ok(!JSON.stringify(drafts).includes('private invoice note'))
    assert.equal(local.store.all('approvals').length, 2)
    assert.ok(local.store.all('approvals').every((a) => a.action.type === 'draft_email' && a.state === 'pending'))
    await button('Edit Payment reminder for invoice B-1').click()
    await button('Save changes').waitFor()
    await button('Cancel').click()
    await page.setViewportSize({ width: 390, height: 844 })
    await button('Open invoices').click()
    await button('Choose CSV').waitFor()
    assert.equal(await invoice('B-1').count(), 0)
    await fits('mobile-start')
    await upload(rows)
    assert.equal(await invoice('B-1').isDisabled(), true)
    assert.equal(await invoice('B-2').isDisabled(), true)
    await fits('mobile-records')
    await page.getByRole('textbox', { name: 'Find customer or invoice' }).fill('fern')
    await invoice('B-4').check()
    await button('Review reminder').click()
    await fits('mobile-review')
    await button('Close invoices').click()
    assert.equal(drafts.length, 2)
    stripe = 'test'
    await button('Open invoices').click()
    await button('Check Stripe').waitFor()
    assert.equal(calls, 0)
    await button('Check Stripe').click()
    await page.getByText('Stripe · Test', { exact: true }).waitFor()
    assert.equal(calls, 1)
    assert.equal(await invoice('STR-2').isDisabled(), true)
    await invoice('STR-1').check()
    await button('Review reminder').click()
    await page.getByText('[Test] Payment reminder for invoice STR-1', { exact: true }).waitFor()
    await button('Close invoices').click()
    assert.equal(calls, 1)
    assert.equal(drafts.length, 2)
    partialFailure = true
    await button('Open invoices').click()
    await upload(rows.map((row) => row.replace('B-', 'C-')))
    await page.getByRole('checkbox', { name: /Select up to/ }).check()
    await button('Review 3 reminders').click()
    await button('Save 3 drafts in chat').click()
    await page
      .getByRole('alert')
      .filter({ hasText: /Check chat/ })
      .waitFor()
    await button('Check chat').click()
    assert.equal(drafts.length, 4)
    assert.equal(local.store.all('approvals').length, 3)
    assert.equal(calls, 1)
    partialFailure = false
    const choose = async (name: string) => {
      await button('Show plugins').click()
      await button('Search plugins').click()
      await page.getByRole('textbox', { name: 'Search plugins' }).fill(name)
      await page.locator('.dp-directory').getByText(name, { exact: true }).click()
    }
    const report = async (text: string) =>
      page.locator('input[type="file"]').setInputFiles({
        name: 'Example report.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(text),
      })
    await choose('QuickBooks Online')
    await fits('QuickBooks narrow setup')
    await button('Try example report').click()
    await invoice('Q-108').waitFor()
    await button('Choose another source').click()
    assert.ok(await button('Choose report').isDisabled())
    await page.getByLabel('Report currency').fill('usd')
    await page.getByLabel('Report dates').selectOption('mdy')
    await report(quickBooksFile)
    await button('Overdue (2)').waitFor()
    await fits('QuickBooks narrow records')
    assert.equal(await invoice('72').isDisabled(), true)
    assert.equal(await invoice('97').isDisabled(), true)
    assert.equal(await invoice('102').isDisabled(), true)
    await button('Check details for invoice 97').click()
    assert.ok(await button('Confirm details').isDisabled())
    await page.getByLabel('Billing email').fill('accounts@example.org')
    assert.ok(await button('Confirm details').isDisabled())
    await page.getByRole('checkbox', { name: /I checked the address/ }).check()
    await fits('QuickBooks narrow check')
    await button('Confirm details').click()
    assert.equal(await invoice('102').isDisabled(), true)
    await invoice('97').check()
    await button('Review reminder').click()
    await page.getByText('Payment reminder for invoice 97', { exact: true }).waitFor()
    assert.equal(drafts.length, 4)
    await button('Save draft in chat').click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(drafts.length, 5)
    assert.match(JSON.stringify(drafts.at(-1)), /USD 358\.25/)
    assert.doesNotMatch(JSON.stringify(drafts.at(-1)), /Bluebell|private invoice|auto@|owner@/)
    await choose('Docusign')
    await fits('Docusign narrow setup')
    await button('Try example report').click()
    await page.getByText('Studio lease', { exact: true }).waitFor()
    assert.equal(await button('Review follow-up').count(), 0)
    await button('Choose another source').click()
    await report(docusignFile)
    await page.getByText('Example supplier agreement', { exact: true }).waitFor()
    assert.equal(await button('Review follow-up').count(), 0)
    await button('Choose another source').click()
    await page.getByLabel('Your Docusign sender email (optional)').fill('owner@example.org')
    await report(docusignFile)
    await page.getByText('Review this role', { exact: true }).waitFor()
    assert.equal(await button('Review follow-up').count(), 2)
    assert.doesNotMatch(
      await dialog.innerText(),
      /private agreement|private number|private address|later@|done@|Complete agreement|Riley/,
    )
    await button('Awaiting signature').click()
    assert.equal(await page.getByText('Review this role', { exact: true }).count(), 0)
    await fits('Docusign narrow records')
    const search = page.getByLabel('Find agreement or recipient')
    await search.fill('Morgan@example.org')
    assert.equal(await button('Review follow-up').count(), 1)
    await button('Review follow-up').click()
    await dialog.locator('.di-review').getByText('morgan@example.org', { exact: true }).waitFor()
    await button('Back to agreements').click()
    await search.fill('')
    await page.setViewportSize({ width: 1280, height: 890 })
    await page.waitForFunction(() => document.querySelector('[role="dialog"]')!.clientWidth > 800)
    await fits('Docusign wide records')
    await button('Review follow-up').first().click()
    await page.getByText('Following up on Docusign request ending in 01ef2090', { exact: true }).waitFor()
    await button('Back to agreements').click()
    assert.equal(drafts.length, 5)
    await button('Review follow-up').first().click()
    await button('Save draft in chat').click()
    await dialog.waitFor({ state: 'detached' })
    assert.equal(drafts.length, 6)
    const action = drafts.at(-1)!
    assert.ok(action.type === 'draft_email')
    assert.deepEqual(action.to, ['jamie@example.org'])
    assert.doesNotMatch(JSON.stringify(action), /Example supplier|private agreement|morgan@|owner@|a1900a1d|http/)
    assert.equal(local.store.all('approvals').length, 5)
    assert.ok(local.store.all('approvals').every((a) => a.action.type === 'draft_email' && a.state === 'pending'))
    await choose('Docusign')
    await page.getByLabel('Your Docusign sender email (optional)').fill('owner@example.org')
    await report(docusignFile)
    await page.getByText('Draft already in chat', { exact: true }).waitFor()
    assert.equal(await button('Review follow-up').count(), 1)
    await button('Close agreements').click()
    assert.equal(calls, 1)
    assert.deepEqual(unexpected, [])
  },
)
