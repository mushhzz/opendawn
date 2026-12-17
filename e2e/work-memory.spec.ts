import { expect, test, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mainId } from '../shared/app.ts'
import { application, listen } from '../server/app.ts'
import { changeWorkMemory, workAttention, workMemoryState } from '../server/memory/work.ts'

const statement = 'Northstar is our client.'

async function fixture(page: Page) {
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-work-memory-ui-'))
  const app = await application({
    dir,
    worker: false,
    clientRoot: process.env.OPENDAWN_MEMORY_BUILD || 'dist/client',
    stream: async function* (request) {
      if (
        request.responseFormat === 'json' &&
        request.messages[0].content === JSON.stringify({ sentence: statement })
      )
        yield JSON.stringify({ kind: 'client', name: 'Northstar', quote: statement })
      else if (request.localEndpoint?.allowed?.() && request.messages[0].content.includes('"name":"Northstar"'))
        yield 'Northstar is a saved client.'
      else yield 'Ordinary fixture answer.'
    },
  })
  const host = await listen(app.server)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== host) {
      errors.push('Unexpected browser request')
      return route.abort()
    }
    if (url.pathname === '/api/models') return route.fulfill({ json: [] })
    return route.continue()
  })
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const panel = settings.getByRole('region', { name: 'Work memory', exact: true })
  return {
    s: app.store,
    panel,
    async start() {
      await page.goto(host)
      await page.locator('.workspace').waitFor()
    },
    async open() {
      await page.keyboard.press('Control+,')
      await settings.locator('.pref-nav').getByRole('button', { name: 'Memory', exact: true }).click()
      await expect(panel).toBeVisible()
    },
    async close() {
      await page.keyboard.press('Escape')
      await expect(settings).toHaveCount(0)
    },
    async check() {
      await expect(settings).toHaveCSS('opacity', '1')
      await page.evaluate(() => document.fonts.ready)
      // Measure the rendered active buttons after their disabled-state transition.
      for (const button of await panel.locator('button.primary:enabled').all())
        await expect(button).toHaveCSS('opacity', '1')
      expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      const report = await new AxeBuilder({ page })
        .include('.work-memory')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      expect(report.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
    },
    async send(text: string) {
      const box = page.locator('.composer textarea')
      await box.fill(text)
      await page.getByRole('button', { name: 'Send message', exact: true }).click()
      await expect(box).toHaveValue('')
    },
    async finish() {
      await app.close()
      rmSync(dir, { recursive: true, force: true })
      expect(errors).toEqual([])
    },
  }
}

test('local priority controls, aliases and editable links work from Settings and desktop chat', async ({
  page,
}) => {
  test.setTimeout(90000)
  const f = await fixture(page)
  const { s, panel } = f
  try {
    await f.start()
    await f.send('Remember client Northstar.')
    await f.send('Keep an eye on this client.')
    await page.getByRole('button', { name: 'Review memory' }).last().click()
    const client = panel.getByRole('article', { name: 'Northstar' })
    await expect(client).toContainText('Prioritize')
    await expect(client.getByRole('button', { name: 'Open source in Everything' })).toHaveCount(2)
    const priorities = panel.getByRole('switch', { name: 'Work priorities' })
    await expect(priorities).not.toBeChecked()
    expect(workAttention(s, mainId, 'Northstar')).toBe('normal')
    await expect(panel.getByRole('switch', { name: 'Suggest work memories' })).toBeDisabled()
    await priorities.click()
    await expect(priorities).toBeChecked()
    expect(workAttention(s, mainId, 'Northstar')).toBe('prioritize')
    await panel.getByRole('button', { name: 'Add work memory' }).click()
    await panel.getByRole('combobox', { name: 'Type', exact: true }).selectOption('project')
    await panel.getByLabel('Name or subject').fill('Atlas')
    await panel.getByLabel('Details').fill('Review in April')
    await panel.getByLabel('Other names or email addresses').fill('Harbor, desk@example.test')
    await panel.getByRole('checkbox', { name: 'Northstar' }).check()
    await f.check()
    await panel.getByRole('button', { name: 'Save work memory' }).click()
    const project = panel.getByRole('article', { name: 'Atlas' })
    await expect(project).toContainText('Linked to Northstar')
    expect(workAttention(s, mainId, { title: 'Review', from: 'Desk <desk@example.test>' })).toBe('prioritize')
    await client.getByRole('button', { name: 'Edit', exact: true }).click()
    const backlink = client.getByRole('checkbox', { name: 'Atlas' })
    await expect(backlink).toBeChecked()
    await backlink.uncheck()
    await client.getByRole('button', { name: 'Save changes' }).click()
    await expect(project).not.toContainText('Linked to Northstar')
    expect(workAttention(s, mainId, 'Harbor')).toBe('normal')
    await f.close()
    await f.send('Stop flagging receipts.')
    await f.open()
    const receipts = panel.getByRole('article', { name: 'receipts' })
    await expect(receipts).toContainText('Quiet')
    expect(workAttention(s, mainId, 'Your receipt')).toBe('quiet')
    await receipts.getByRole('switch').click()
    await expect(receipts.getByRole('switch')).not.toBeChecked()
    expect(workAttention(s, mainId, 'Your receipt')).toBe('normal')
    await receipts.getByRole('button', { name: 'Forget' }).click()
    await receipts.getByRole('button', { name: 'Cancel' }).click()
    await receipts.getByRole('button', { name: 'Forget' }).click()
    await receipts.getByRole('button', { name: 'Remove' }).click()
    await expect(receipts).toHaveCount(0)
    await f.check()
  } finally {
    await f.finish()
  }
})

test('narrow review can correct a grounded suggestion and jump to the original typed statement', async ({
  page,
}) => {
  test.setTimeout(90000)
  const f = await fixture(page)
  const { s, panel } = f
  try {
    await page.setViewportSize({ width: 335, height: 710 })
    s.meta('preferences', { ...s.settings, generateMemory: true, theme: 'dark' })
    changeWorkMemory(s, { action: 'access', option: 'suggest', value: true, version: workMemoryState(s).version })
    changeWorkMemory(s, { action: 'access', option: 'recall', value: true, version: workMemoryState(s).version })
    await f.start()
    await f.send(statement)
    await page.getByRole('button', { name: 'Review memory' }).click()
    const source = workMemoryState(s).items[0].source!
    const item = panel.getByRole('article', { name: 'Northstar', exact: true })
    await expect(item).toContainText(statement)
    await item.getByRole('button', { name: 'Review and edit' }).click()
    await item.getByLabel('Name or subject').fill('North Star')
    await item.getByLabel('Details').fill('Renewal in May')
    await f.check()
    await item.getByRole('button', { name: 'Approve changes' }).click()
    const corrected = panel.getByRole('article', { name: 'North Star', exact: true })
    await expect(corrected).toContainText('Renewal in May')
    await expect(corrected).toContainText(statement)
    await expect(corrected).not.toContainText('Paused')
    await f.check()
    await corrected.getByRole('button', { name: 'Open source in Everything' }).click()
    await expect(page.locator('[data-message="' + source.id + '"]')).toBeInViewport()
    await f.open()
    await panel.getByRole('switch', { name: 'Suggest work memories' }).click()
    await expect(corrected).toContainText('Paused')
  } finally {
    await f.finish()
  }
})

test('a named local server needs explicit confirmation and independent choices for work memory', async ({
  page,
}) => {
  test.setTimeout(90000)
  process.env.OPENDAWN_OPENAI_BASE_URL = 'http://127.0.0.1:8231/private-fixture/v1'
  const f = await fixture(page)
  const { s, panel } = f
  try {
    await page.setViewportSize({ width: 355, height: 770 })
    const model = { provider: 'openai', model: 'fixture/Qwen3.5-4B' } as const
    s.meta('preferences', { ...s.settings, model })
    await f.start()
    await f.send('Keep an eye on client Northstar.')
    await f.open()
    await expect(panel).toContainText(model.model)
    await expect(panel).toContainText('http://127.0.0.1:8231')
    await expect(panel).not.toContainText('private-fixture')
    const trust = panel.getByRole('button', { name: 'Trust this local model' })
    const confirm = panel.getByRole('button', { name: 'Confirm local trust' })
    const recall = panel.getByRole('switch', { name: 'Use work memory in chat' })
    const briefs = panel.getByRole('switch', { name: 'Work priorities' })
    const suggest = panel.getByRole('switch', { name: 'Suggest work memories' })
    await expect(recall).toBeDisabled()
    await expect(briefs).toBeDisabled()
    await trust.click()
    await expect(confirm).toBeVisible()
    await expect(panel).toContainText('never forwards requests')
    await f.check()
    await panel.getByRole('button', { name: 'Cancel' }).click()
    expect(workMemoryState(s).local?.trusted).toBe(false)
    await trust.click()
    await confirm.click()
    await expect(panel).toContainText('Trusted for work memory')
    await expect(recall).toBeEnabled()
    await expect(recall).not.toBeChecked()
    await expect(briefs).not.toBeChecked()
    await expect(suggest).toBeDisabled()
    expect(workAttention(s, mainId, 'Northstar', model)).toBe('normal')
    await briefs.click()
    await expect(briefs).toBeChecked()
    expect(workAttention(s, mainId, 'Northstar', model)).toBe('prioritize')
    await recall.click()
    await expect(recall).toBeChecked()
    await f.check()
    await f.close()
    await f.send('What about Northstar?')
    await expect(page.getByText('Northstar is a saved client.', { exact: true })).toBeVisible()
    await f.open()
    await panel.getByRole('button', { name: 'Remove trust' }).click()
    await expect(trust).toBeVisible()
    await expect(recall).toBeDisabled()
    await expect(recall).not.toBeChecked()
    await expect(briefs).not.toBeChecked()
    expect(workAttention(s, mainId, 'Northstar', model)).toBe('normal')
  } finally {
    await f.finish()
    delete process.env.OPENDAWN_OPENAI_BASE_URL
  }
})
