import { test as base, expect, type Page, type Locator } from '@playwright/test'
import { application, listen } from '../server/app.ts'
import type { Workspace } from '../shared/app.ts'
import type { ModelRequest } from '../shared/providers.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

type App = {
  host: string
  dir: string
  api: <T = Workspace>(path?: string, method?: string, body?: object) => Promise<T>
  log: ModelRequest[]
  instance: Awaited<ReturnType<typeof application>>
}
export const test = base.extend<{ opendawn: App }>({
  opendawn: async ({ page }, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'opendawn-e2e-'))
    const log: ModelRequest[] = []
    const instance = await application({
      dir,
      worker: false,
      stream: async function* (request) {
        log.push(request)
        const prompt = request.messages.at(-1)?.content || ''
        if (prompt.includes('Long running test') && log.length === 1) {
          yield 'Working on it'
          await wait(15000, undefined, { signal: request.signal })
        } else if (prompt.includes('History stream test')) {
          for (let i = 1; i <= 12; i++) {
            yield 'Part ' + i + '. '
            await wait(160, undefined, { signal: request.signal })
          }
          yield 'History stream finished.'
        } else if (
          request.system.includes('Propose code for the user to review') ||
          prompt.includes('Propose code for the user to review')
        ) {
          yield JSON.stringify({
            summary: 'Add the Seashell page',
            files: [
              { path: 'index.html', content: '<h1>Seashell</h1>' },
              { path: 'README.md', content: 'Local project.' },
            ],
          })
        } else if (request.system.includes('personal morning brief')) {
          yield JSON.stringify({ picks: [1, 3] })
        } else if (request.responseFormat === 'json') {
          yield JSON.stringify({
            title: 'Workshop',
            to: [],
            subject: 'Conference next steps',
            body: 'Thanks for sharing the brief.',
            filename: 'draft.md',
            content: 'First draft',
          })
        } else if (request.system.includes('body of a meeting brief')) {
          yield '## Purpose\n\nCheck the venue arrangement from the invitation [1].'
        } else if (request.system.includes('complete Markdown document')) {
          yield '# Revised brief\n\nThe budget is now $80. Everything else stays as agreed.'
        } else {
          yield 'Here is **the result**.\n\n'
          await wait(90)
          yield 'All done.'
        }
      },
    })
    const host = await listen(instance.server)
    const api: App['api'] = async (path = 'state', method = 'GET', body) => {
      const response = await fetch(host + '/api/' + path, {
        method,
        headers: { 'X-OpenDawn': '1', 'Content-Type': 'application/json', Origin: host },
        body: body ? JSON.stringify(body) : undefined,
      })
      if (!response.ok) throw Error(response.status + ' ' + (await response.text()))
      return response.status === 204 ? undefined : response.json()
    }
    const errors: string[] = []
    const outgoing: string[] = []
    page.on('pageerror', (e) => errors.push(e.name + ' ' + e.message))
    page.on('console', (entry) => {
      if (entry.type() === 'error' && !entry.text().includes('Failed to load resource'))
        errors.push(entry.text().slice(0, 300))
    })
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (!['http:', 'https:'].includes(url.protocol)) return route.continue()
      if (url.origin !== host) {
        outgoing.push(url.origin)
        return route.abort()
      }
      if (url.pathname === '/api/models')
        return route.fulfill({
          json: [
            {
              id: 'ollama',
              name: 'Ollama',
              available: true,
              local: true,
              models: ['qwen3.5:4b', 'sample:1b'],
              defaultModel: 'qwen3.5:4b',
              supportsImages: true,
              detail: 'Local test model',
            },
            {
              id: 'codex',
              name: 'Codex',
              available: true,
              local: false,
              models: [],
              defaultModel: '',
              supportsImages: true,
              detail: 'Fixture sign-in',
            },
          ],
        })
      return route.continue()
    })
    try {
      await page.goto(host)
      await expect(page.locator('.workspace')).toBeVisible()
      await use({ host, dir, api, log, instance })
      expect(errors, 'Unexpected console or page exception').toEqual([])
      expect(outgoing, 'Page asked for off-device resources').toEqual([])
    } finally {
      await page.close().catch(() => {})
      await instance.close()
      rmSync(dir, { recursive: true, force: true })
    }
  },
})
export { expect }
export const button = (context: Page | Locator, name: string) => context.getByRole('button', { name, exact: true })
export const item = (context: Page, name: string) => context.getByRole('menuitem', { name, exact: true })
export const field = (context: Page | Locator, name: string) => context.getByRole('textbox', { name, exact: true })
export async function sendMessage(page: Page, text: string) {
  await page.locator('.chat .composer textarea').fill(text)
  await button(page.locator('.chat'), 'Send message').click()
}
export async function settings(page: Page, section: string) {
  await page.keyboard.press('Control+,')
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await button(page.locator('.pref-nav'), section).click()
}
export async function closeDialog(page: Page) {
  await button(page, 'Close dialog').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}
