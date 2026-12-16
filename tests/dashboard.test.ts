import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, webkit } from 'playwright'
import { AxeBuilder } from '@axe-core/playwright'
import { attach, exportFile, version, writeArtifact } from '../server/files.ts'
import { enqueue } from '../server/intent.ts'
import { mainId } from '../shared/app.ts'
import { dashboard } from '../server/dashboard.ts'
import { appFixture, idle } from './harness.ts'

const records =
  'Market,Region,Orders,Sales,Return rate\nMelbourne,South,284,$16290,3.8%\nAdelaide,South,126,$7142,6.2%\nCairns,North,114,$6480,5.5%\nSydney,East,407,$22380,2.4%\nBrisbane,East,347,$20300,4.7%\nDarwin,North,73,$4210,3.1%\nTotal,,1351,$76802,4.2%'
const request = 'Build a dashboard for Sales from this CSV, with Region filters.'

test('an attached dashboard is an independent HTML snapshot and never sends cells to a model', async (t) => {
  const { store, worker, calls } = await appFixture(t)
  const csv = await attach(store, 'market_sales.csv', Buffer.from(records))
  const response = enqueue(store, { channel: mainId, attachments: [csv.id], text: request })
  worker.kick()
  await idle(store)
  const result = store.need('messages', response.id)
  assert.equal(result.status, 'done', result.error)
  const file = store.need('artifacts', result.artifact!)
  assert.equal(file.kind, 'page')
  const html = version(store, file.id).body
  const out = await exportFile(file, html, 'html')
  assert.equal(out.type, 'text/html')
  assert.equal(out.content.toString(), html)
  assert.match(html, /\$76,802/)
  assert.match(html, /1 labeled total row excluded/)
  assert.equal(calls.length, 0)
})

test('a dashboard follows the selected sheet revision, evaluates supported formulas and leaves that sheet intact', async (t) => {
  const { store, worker, calls } = await appFixture(t)
  const sheet = writeArtifact(
    store,
    { title: 'Sales', kind: 'sheet', channel: mainId },
    'Town,Visits,Rate,Sales\nTown A,5,4,=B2*C2\nTown B,3,6,=B3*C3',
    'you',
  )
  store.addMessage({ channel: mainId, role: 'assistant', artifact: sheet.id, text: 'Ready.' })
  const output = enqueue(store, { channel: mainId, text: 'Build a dashboard of Sales from this spreadsheet.' })
  writeArtifact(store, sheet, 'Town,Sales\nTown C,710', 'you')
  worker.kick()
  await idle(store)
  const id = store.need('messages', output.id).artifact!
  assert.notEqual(id, sheet.id)
  assert.match(version(store, id).body, /<strong id="total">38<\/strong>/)
  assert.match(version(store, sheet.id).body, /Town C,710/)
  assert.equal(calls.length, 0)
})

test('invalid or incompatible tables have a useful error instead of an invented metric', () => {
  for (const input of [
    'Name,Value\na,$10\nb,€12',
    'A,B,B\na,1,2',
    'Name,Value\nx,22\ny,',
    'Name,Amount\na,1\nSubtotal,1',
  ]) {
    assert.throws(() => dashboard(request, 'Source', input), /numeric column/)
  }
})

for (const engine of [chromium, webkit])
  test(
    engine.name() +
      ' runs the exported dashboard offline, survives hostile text, switches metrics and filters the correct rows',
    async (t) => {
      const browser = await engine.launch({ headless: true })
      t.after(() => browser.close())
      const context = await browser.newContext({ offline: true, viewport: { width: 390, height: 585 } })
      const page = await context.newPage()
      page.setDefaultTimeout(3600)
      const errors: string[] = [],
        requests: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('request', (r) => requests.push(r.url()))
      const sample = records.replace('Darwin', '</script><img src=https://example.test/image onerror=alert(1)>')
      const { body } = dashboard(request, 'A <script>bad()</script>', sample)
      await page.setContent(body)
      assert.equal(await page.locator('script').count(), 1)
      assert.equal(await page.locator('img').count(), 0)
      const report = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      assert.deepEqual(
        report.violations.map((v) => [v.id, v.nodes[0]?.target]),
        [],
      )
      assert.equal(await page.locator('#count').textContent(), '6')
      assert.equal(await page.locator('#total').textContent(), '$76,802')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
      await page.getByRole('button', { name: 'South', exact: true }).click()
      assert.equal(await page.locator('#count').textContent(), '2')
      assert.equal(await page.locator('#total').textContent(), '$23,432')
      await page.getByRole('group', { name: 'Measure' }).getByText('Return rate').click()
      assert.equal(await page.locator('#total').textContent(), '5%')
      assert.equal(await page.locator('#method').textContent(), 'Mean (unweighted)')
      await page.getByRole('columnheader', { name: 'Market' }).getByRole('button').click()
      assert.equal(await page.locator('tbody tr').first().locator('td').first().textContent(), 'Adelaide')
      await page.getByRole('searchbox').fill('Melbourne')
      assert.equal(await page.locator('#total').textContent(), '3.8%')
      await page.getByRole('searchbox').fill('Nothing like this')
      assert.equal(await page.locator('#scope').textContent(), 'No matching records')
      await page.getByRole('button', { name: 'Reset', exact: true }).click()
      assert.equal(await page.locator('#total').textContent(), '$76,802')
      assert.equal(await page.locator('tbody tr').count(), 6)
      assert.deepEqual(errors, [])
      assert.deepEqual(requests, [])
    },
  )
