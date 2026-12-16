import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application, listen } from '../server/app.ts'

test('reusing a loopback port isolates browser tabs, drafts, and stale writes', async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), 'opendawn-workspaces-'))
  const start = async (name: string) =>
    application({
      dir: join(parent, name),
      worker: false,
      stream: async function* () {
        yield 'Test reply.'
      },
    })
  let app = await start('desktop')
  try {
    const url = await listen(app.server)
    const port = Number(new URL(url).port)
    const original = app.store.workspaceId
    const draft = page.getByRole('textbox', { name: 'Message OpenDawn', exact: true })
    await page.goto(url)
    await draft.fill('Keep in desktop')
    await expect
      .poll(() => page.evaluate(() => Object.values(sessionStorage).some((v) => v.includes('Keep in desktop'))))
      .toBe(true)
    await app.close()
    app = await start('checkout')
    await listen(app.server, port)
    expect(app.store.workspaceId).not.toBe(original)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(page.getByRole('alert')).toContainText('Workspace changed')
    await expect(draft).toHaveCount(0)
    const stale = await fetch(url + '/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OpenDawn': '1', Origin: url, 'X-OpenDawn-Workspace': original },
      body: JSON.stringify({ channel: 'everything', text: 'Stale submission' }),
    })
    expect(stale.status).toBe(409)
    expect(app.store.all('jobs')).toHaveLength(0)
    expect(app.store.all('messages').filter((m) => m.role === 'user')).toHaveLength(0)
    await page.reload()
    await expect(draft).toHaveValue('')
    await draft.fill('Stay in checkout')
    await app.close()
    app = await start('desktop')
    await listen(app.server, port)
    expect(app.store.workspaceId).toBe(original)
    await page.reload()
    await expect(draft).toHaveValue('Keep in desktop')
    const changed = await fetch(url + '/api/reset', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-OpenDawn': '1',
        Origin: url,
        'X-OpenDawn-Workspace': original,
      },
      body: JSON.stringify({ confirm: 'DELETE' }),
    })
    expect(changed.status).toBe(204)
    expect(app.store.workspaceId).not.toBe(original)
    await expect(page.getByRole('alert')).toContainText('Workspace changed')
    await page.reload()
    await expect(draft).toHaveValue('')
  } finally {
    await page.close()
    await app.close()
    rmSync(parent, { recursive: true, force: true })
  }
})
