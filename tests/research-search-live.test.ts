import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { application, listen } from '../server/app.ts'
import { streamModel } from '../server/providers/index.ts'
import { version } from '../server/files.ts'
import { folder, idle } from './harness.ts'

// Explicit opt-in. Only a fixed public search, three Wikipedia results, and
// the machine's own Ollama service are contacted. No sign-in or user history.
test(
  'live public multi-source search creates a local Qwen document with two reviewed links',
  {
    skip: process.env.OPENDAWN_TEST_RESEARCH !== '1',
    timeout: 180000,
  },
  async (t) => {
    const requests: string[] = []
    const app = await application({
      dir: folder(t),
      worker: false,
      stream: async function* (request) {
        assert.equal(request.config.provider, 'ollama')
        requests.push(request.messages.at(-1)!.content)
        yield* streamModel(request)
      },
    })
    t.after(() => app.close())
    const origin = await listen(app.server)
    const browser = await chromium.launch({ headless: true })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1440, height: 820 } })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (!['http:', 'https:'].includes(url.protocol) || url.origin === origin) return route.continue()
      errors.push(url.origin)
      return route.abort()
    })
    page.setDefaultTimeout(35000)
    const shot = async (name: string) => {
      if (process.env.OPENDAWN_TEST_SCREENSHOTS)
        await page.screenshot({ path: '.local/qa/live/research-' + name + '.png', animations: 'disabled' })
    }
    await page.goto(origin)
    const prompt =
      'Research solar eclipses and write a short report on the two selected pages. Give one specific fact from each, under 130 words.'
    const form = page.locator('.chat .composer')
    await form.locator('textarea').fill(prompt)
    await form.getByRole('button', { name: 'Send message', exact: true }).click()
    await page.locator('.message-card').filter({ hasText: 'Search the web' }).click()
    const dialog = page.getByRole('dialog', { name: 'Search the web' })
    const press = async (name: string) => dialog.getByRole('button', { name, exact: true }).click()
    const terms = dialog.getByRole('textbox', { name: 'Search terms' })
    assert.equal(await terms.inputValue(), 'solar eclipses')
    await press('Search')
    await press('Select pages')
    const choices = dialog.getByRole('checkbox', { name: /^Select / })
    assert.ok((await choices.count()) >= 3)
    for (const i of [0, 1, 2]) await choices.nth(i).check()
    await press('Review pages')
    await shot('review')
    const read = page.waitForResponse((r) => r.url() === origin + '/api/web-search/read')
    await press('Read pages')
    const response = await read
    assert.equal(response.ok(), true)
    const { results } = (await response.json()) as {
      results: { text?: string; url: string; title: string; error?: string }[]
    }
    const available = results.filter((r) => r.text)
    assert.ok(available.length >= 2, JSON.stringify(results.map((r) => r.error || r.title)))
    assert.equal(requests.length, 0)
    await dialog.getByRole('combobox', { name: 'Output' }).selectOption('document')
    for (const i of [0, 1])
      await dialog
        .getByRole('checkbox', { name: /^Share / })
        .nth(i)
        .check()
    await shot('selection')
    const sending = page.waitForResponse((r) => r.url() === origin + '/api/messages')
    await press('Send 2 excerpts')
    const sent = await sending
    assert.ok(sent.ok(), await sent.text())
    const { id } = await sent.json()
    await idle(app.store, 95000)
    const result = app.store.need('messages', id)
    assert.equal(result.status, 'done', result.error)
    assert.ok(result.artifact)
    assert.ok(requests.length >= 1 && requests.length <= 2)
    assert.equal(
      app.store.all('messages').filter((m) => m.role === 'user' && m.text === prompt && !m.internal).length,
      1,
    )
    for (const item of available.slice(0, 2)) assert.ok(requests[0].includes(item.url), item.url)
    if (available[2]) assert.ok(!requests[0].includes(available[2].url))
    const doc = app.store.need('artifacts', result.artifact)
    assert.equal(doc.kind, 'document')
    assert.deepEqual(
      doc.webSources?.map((source) => source.url),
      available.slice(0, 2).map((source) => source.url),
    )
    const body = version(app.store, doc.id).body
    assert.match(body, /eclipse/i)
    for (const row of doc.webSources!) assert.ok(body.includes(row.url))
    assert.equal(app.worker.browser.status().mode, 'closed')
    assert.equal(app.store.jobForMessage(id)?.research, undefined)
    await page
      .locator('[data-message="' + id + '"] .file-tile')
      .first()
      .click()
    await page.getByRole('button', { name: 'File sources', exact: true }).click()
    await page.locator('.file-sources a').first().waitFor()
    assert.equal(await page.locator('.file-sources a').count(), 2)
    await shot('file')
    if (process.env.OPENDAWN_TEST_RESEARCH_DEBUG) console.log(requests.length, result.sourceWarning, body)
    assert.deepEqual(errors, [])
  },
)
