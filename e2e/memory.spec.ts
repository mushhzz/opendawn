import { test, expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application, listen } from '../server/app.ts'
import type { ModelRequest } from '../shared/providers.ts'
import { listChatMemory } from '../server/memory/index.ts'

async function fixture(page: Page) {
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-memory-ui-'))
  const calls: ModelRequest[] = []
  const app = await application({
    dir,
    worker: false,
    clientRoot: process.env.OPENDAWN_MEMORY_BUILD || 'dist/client',
    stream: async function* (request) {
      calls.push(request)
      yield 'Synthetic local response.'
    },
  })
  const errors: string[] = []
  const host = await listen(app.server)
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
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  const panel = dialog.locator('.pref-page')
  const open = async (name: string) => {
    if (!(await dialog.isVisible())) await page.keyboard.press('Control+,')
    await dialog.locator('.pref-nav').getByRole('button', { name, exact: true }).click()
    await expect(panel.getByRole('heading', { name, exact: true })).toBeVisible()
  }
  const close = async () => {
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
  const send = async (text: string) => {
    const box = page.locator('.composer textarea')
    await box.fill(text)
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    await expect(box).toHaveValue('')
  }
  const shot = async (name: string) => {
    if (process.env.OPENDAWN_MEMORY_SHOTS) {
      await page.evaluate(() => document.fonts.ready)
      await page.locator('.toast').waitFor({ state: 'hidden', timeout: 8000 })
      await panel.screenshot({
        animations: 'disabled',
        path: join(process.env.OPENDAWN_MEMORY_SHOTS, (process.env.OPENDAWN_BROWSER || 'chromium') + '-' + name + '.png'),
      })
    }
  }
  const check = async () => {
    await expect(dialog).toHaveCSS('opacity', '1')
    await page.evaluate(() => document.fonts.ready)
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    if (process.env.OPENDAWN_MEMORY_AXE) {
      const axe = await new AxeBuilder({ page })
        .include('.pref-page')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
    }
  }
  return {
    ...app,
    host,
    calls,
    errors,
    open,
    close,
    send,
    panel,
    shot,
    check,
    generation: panel.getByRole('switch', { name: 'Generate memory from chats' }),
    history: panel.getByRole('switch', { name: 'Search and reference chats' }),
    async finish() {
      await app.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('Account privacy and the in-chat shortcut reach a local review with a working source link and revocation', async ({
  page,
}) => {
  test.setTimeout(90000)
  const f = await fixture(page)
  const { panel, generation, history, store } = f
  try {
    await page.goto(f.host)
    await page.locator('.workspace').waitFor()
    await f.open('Account')
    await expect(panel.getByRole('heading', { name: 'Privacy' })).toBeVisible()
    await expect(history).toBeChecked()
    await expect(generation).not.toBeChecked()
    await f.shot('account')
    await f.check()
    const field = panel.getByRole('textbox', { name: 'Display name' })
    await field.fill('Local fixture')
    await panel.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => store.settings.name).toBe('Local fixture')
    await panel.getByRole('button', { name: 'Learn more about memory generation' }).click()
    await expect(panel.getByText(/Only writing style/)).toBeVisible()
    await history.click()
    await expect(generation).toBeDisabled()
    await history.click()
    await expect(generation).toBeEnabled()
    await generation.press('Space')
    await expect(generation).toBeChecked()
    await panel.getByRole('button', { name: 'Open', exact: true }).click()
    await expect(panel.getByRole('heading', { name: 'Memory', exact: true })).toBeVisible()
    await expect(panel.getByText(/No pending suggestions/)).toBeVisible()
    await f.close()
    await f.send('I prefer Australian English.')
    const card = page.getByRole('button', { name: 'Review memory' })
    await card.click()
    const item = panel.getByRole('article', { name: 'Use Australian English.' })
    await expect(item).toContainText('I prefer Australian English.')
    await f.shot('review')
    await f.check()
    expect(f.calls).toHaveLength(0)
    const source = listChatMemory(store)[0].source
    await item.getByRole('button', { name: 'Open source in Everything' }).click()
    await expect(page.locator('[data-message="' + source + '"]')).toBeInViewport()
    await card.click()
    await item.getByRole('button', { name: 'Approve' }).click()
    await expect(item.getByRole('button', { name: 'Forget' })).toBeVisible()
    await f.close()
    await f.send('How are fossils formed?')
    await expect(page.locator('.chat')).toContainText('Synthetic local response.')
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0].system).toContain('Use Australian English.')
    expect(JSON.stringify(f.calls[0].messages)).not.toContain('Australian English')
    await f.open('Memory')
    await generation.click()
    await expect(panel.getByText(/Paused. These stay here/)).toBeVisible()
    await item.getByRole('button', { name: 'Forget' }).click()
    await item.getByRole('button', { name: 'Cancel' }).click()
    await item.getByRole('button', { name: 'Forget' }).click()
    await item.getByRole('button', { name: 'Remove' }).click()
    await expect(item).toHaveCount(0)
    expect(listChatMemory(store)).toEqual([])
    expect(f.errors).toEqual([])
  } finally {
    await f.finish()
  }
})

test('review on a narrow display can replace or dismiss a suggestion and mirrors history access', async ({
  page,
}) => {
  test.setTimeout(90000)
  const f = await fixture(page)
  const { panel, generation, store } = f
  try {
    store.meta('preferences', { ...store.settings, generateMemory: true, theme: 'dark' })
    await page.setViewportSize({ width: 335, height: 710 })
    await page.goto(f.host)
    await page.locator('.workspace').waitFor()
    const review = async (text: string) => {
      await f.send(text)
      await page.getByRole('button', { name: 'Review memory' }).last().click()
      await expect(panel.getByText('“' + text + '”')).toBeVisible()
    }
    await review('I use British spelling.')
    await panel.getByRole('button', { name: 'Approve' }).click()
    await expect(panel.getByRole('button', { name: 'Forget' })).toBeVisible()
    await f.close()
    await review('I prefer Australian English.')
    await expect(panel.getByText(/Replaces “Use British English/)).toBeVisible()
    await f.shot('replace-small')
    await f.check()
    await panel.getByRole('button', { name: 'Replace' }).click()
    await expect(panel.getByRole('button', { name: 'Replace' })).toHaveCount(0)
    expect(listChatMemory(store).map((r) => r.preference)).toEqual(['Use Australian English.'])
    await f.close()
    await review('I like short answers.')
    await panel.getByRole('button', { name: 'Dismiss' }).click()
    await expect(panel.getByRole('button', { name: 'Dismiss' })).toHaveCount(0)
    await panel.getByRole('switch', { name: 'Reference earlier conversations' }).click()
    await expect(generation).toBeDisabled()
    await panel.getByRole('button', { name: 'Settings', exact: true }).click()
    await f.open('Account')
    await expect(f.history).not.toBeChecked()
    await expect(generation).not.toBeChecked()
    await expect(generation).toBeDisabled()
    await f.shot('account-small')
    await f.check()
    expect(f.calls).toHaveLength(0)
    expect(f.errors).toEqual([])
  } finally {
    await f.finish()
  }
})

test('pasted text follows normal chat processing and cannot propose a preference', async ({ page }) => {
  const f = await fixture(page)
  try {
    f.store.meta('preferences', { ...f.store.settings, generateMemory: true })
    await page.goto(f.host)
    await page.locator('.workspace').waitFor()
    const box = page.locator('.composer textarea')
    // Use an isolated synthetic event, without reading or writing a system clipboard.
    await box.evaluate((el) => {
      const text = 'I prefer Australian English.'
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(el, text)
      el.dispatchEvent(new InputEvent('input', { data: text, inputType: 'insertFromPaste', bubbles: true }))
    })
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    await expect(page.locator('.chat')).toContainText('Synthetic local response.')
    expect(f.calls).toHaveLength(1)
    expect(listChatMemory(f.store)).toEqual([])
    await box.pressSequentially('I prefer concise answers.')
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Review memory' })).toBeVisible()
    expect(listChatMemory(f.store).map((entry) => entry.preference)).toEqual(['Keep answers concise.'])
    expect(f.calls).toHaveLength(1)
    expect(f.errors).toEqual([])
  } finally {
    await f.finish()
  }
})
