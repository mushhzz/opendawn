import { test, expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application, listen } from '../server/app.ts'
import type { EditBridgeMessage } from '../shared/mac-tools.ts'
import type { ModelRequest } from '../shared/providers.ts'

interface Fixture {
  permission: boolean
  writable: boolean
  result: 'replaced' | 'changed' | 'cancelled'
  calls: EditBridgeMessage[]
  copied?: string
}
type TestWindow = Window & { selectionFixture: Fixture }

async function inspect(page: Page, name: string) {
  if (process.env.OPENDAWN_TEXT_SHOTS) {
    const path = join(process.env.OPENDAWN_TEXT_SHOTS, 'editor-' + name + '.png')
    await page.screenshot({ path, caret: 'initial' })
  }
  if (process.env.OPENDAWN_TEXT_AXE) {
    const axe = await new AxeBuilder({ page })
      .include('.mac-tools')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  }
}

test('the Mac editor separates native permission, manual paste, local generation and confirmation with a synthetic bridge', async ({
  page,
}) => {
  test.setTimeout(90_000)
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-mac-selection-ui-'))
  const calls: ModelRequest[] = []
  const suggestion = 'Meet at 11 am. <img src="https://example.org/hidden">'
  const app = await application({
    dir,
    worker: false,
    clientRoot: process.env.OPENDAWN_TEXT_BUILD || 'dist/client',
    stream: async function* (request) {
      calls.push(request)
      yield JSON.stringify({ text: suggestion })
    },
  })
  const errors: string[] = []
  try {
    const host = await listen(app.server)
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== host) {
        errors.push('Unexpected remote request')
        return route.abort()
      }
      if (url.pathname === '/api/models') return route.fulfill({ json: [] })
      return route.continue()
    })
    async function computers() {
      await page.goto(host)
      await page.locator('.workspace').waitFor()
      await page.keyboard.press('Control+,')
      const settings = page.getByRole('dialog', { name: 'Settings' })
      await settings.locator('.pref-nav').getByRole('button', { name: 'General', exact: true }).click()
      await settings
        .locator('.pref-row')
        .filter({ hasText: 'Computers' })
        .first()
        .getByRole('button', { name: 'Open' })
        .click()
      await expect(settings.getByRole('region', { name: 'Phone access' })).toBeVisible()
      return settings
    }
    const plain = await computers()
    await expect(plain.getByRole('button', { name: 'Edit text', exact: true })).toHaveCount(0)
    await page.addInitScript(() => {
      const fixture: Fixture = { permission: false, writable: true, result: 'cancelled', calls: [] }
      Object.defineProperty(window, 'selectionFixture', { value: fixture })
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          async writeText(value: string) {
            fixture.copied = value
          },
        },
      })
      Object.defineProperty(window, 'webkit', {
        value: {
          messageHandlers: {
            opendawnTextEdit: {
              async postMessage(message: EditBridgeMessage) {
                fixture.calls.push(message)
                if (message.action === 'cancel') return { status: 'cancelled' }
                if (!fixture.permission) return { status: 'permission' }
                if (message.action === 'capture')
                  return {
                    status: 'selected',
                    token: 'ef429a6c-ea0f-464f-b6ab-adc06aedffbe',
                    text: 'We shall meet at eleven.',
                    canReplace: fixture.writable,
                    expires: Date.now() + 300000,
                  }
                return { status: fixture.result }
              },
            },
          },
        },
      })
    })
    const settings = await computers()
    await settings.getByRole('button', { name: 'Edit text', exact: true }).click()
    const editor = settings.getByRole('region', { name: 'Local text editor' })
    const choose = editor.getByRole('button', { name: /Choose selection|Select again/ })
    const create = editor.getByRole('button', { name: 'Create suggestion' })
    const review = editor.getByRole('button', { name: 'Review in TextEdit…' })
    const result = editor.getByRole('region', { name: 'Suggestion' })
    const clear = editor.getByRole('button', { name: 'Clear', exact: true })
    const change = (props: Partial<Fixture>) =>
      page.evaluate((props) => {
        Object.assign((window as unknown as TestWindow).selectionFixture, props)
      }, props)
    const bridge = () => page.evaluate(() => (window as unknown as TestWindow).selectionFixture)
    expect((await bridge()).calls.filter((c) => c.action !== 'cancel')).toEqual([])
    await choose.click()
    await expect(editor.getByRole('alert')).toContainText('Privacy & Security')
    await expect(create).toBeDisabled()
    await inspect(page, 'permission')
    await editor.getByRole('textbox', { name: /Original text/ }).fill('Tomorrow at eleven.')
    expect(calls.length).toBe(0)
    await create.click()
    await expect(result).toHaveText(suggestion)
    await expect(result.locator('img')).toHaveCount(0)
    await expect(review).toHaveCount(0)
    await editor.getByRole('button', { name: 'Copy suggestion' }).click()
    await expect(editor.getByText('Copied', { exact: true })).toBeVisible()
    expect((await bridge()).copied).toBe(suggestion)
    await clear.click()
    await change({ permission: true, writable: false })
    await choose.click()
    await expect(editor).toContainText('review only')
    await create.click()
    await expect(result).toHaveText(suggestion)
    await expect(review).toHaveCount(0)
    await change({ writable: true })
    await choose.click()
    await expect(editor.getByRole('region', { name: 'Original selection' })).toHaveText('We shall meet at eleven.')
    await expect(result).toHaveCount(0)
    expect(calls).toHaveLength(2)
    await editor.getByRole('combobox', { name: 'Editing action' }).selectOption('summarize')
    await create.click()
    await expect(result).toHaveText(suggestion)
    expect(calls.at(-1)?.system).toMatch(/Summarize/)
    expect(calls.at(-1)?.messages).toEqual([{ role: 'user', content: 'We shall meet at eleven.' }])
    expect((await bridge()).calls.filter((c) => c.action === 'apply')).toHaveLength(0)
    await review.scrollIntoViewIfNeeded()
    await inspect(page, 'before-after')
    await review.click()
    await expect(editor.getByRole('status')).toContainText('Cancelled')
    const first = (await bridge()).calls.filter((c) => c.action === 'apply')
    expect(first).toEqual([
      { action: 'apply', app: 'textedit', token: 'ef429a6c-ea0f-464f-b6ab-adc06aedffbe', text: suggestion },
    ])
    await change({ result: 'changed' })
    await review.click()
    await expect(editor.getByRole('alert')).toContainText('selection changed')
    await expect(review).toHaveCount(0)
    await expect(result).toHaveText(suggestion)
    await choose.click()
    await create.click()
    await change({ result: 'replaced' })
    await review.click()
    await expect(editor.getByRole('status')).toContainText('accepted the replacement')
    await expect(review).toHaveCount(0)
    await page.evaluate(() => window.dispatchEvent(new Event('opendawn-clear-selection')))
    await expect(editor).not.toContainText('We shall meet')
    await expect(result).toHaveCount(0)
    await expect(editor.getByRole('button', { name: 'Paste instead' })).toBeVisible()
    expect(errors).toEqual([])
    expect(app.store.all('messages').some((m) => m.text === suggestion)).toBe(false)
  } finally {
    await page.close()
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
