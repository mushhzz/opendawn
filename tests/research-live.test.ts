import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application, listen } from '../server/app.ts'
import { version } from '../server/files.ts'
import { streamModel } from '../server/providers/index.ts'
import { idle } from './harness.ts'

test(
  'public example.com reading through the isolated browser becomes an attributed, editable local document',
  {
    skip: process.env.OPENDAWN_TEST_WEB !== '1',
    timeout: 180000,
  },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'opendawn-live-public-'))
    let calls = 0
    const instance = await application({
      dir,
      worker: false,
      stream: async function* (request) {
        assert.equal(request.config.provider, 'ollama')
        assert.match(request.messages.at(-1)!.content, /example domain/i)
        calls++
        yield* streamModel(request)
      },
    })
    const browser = await chromium.launch({ headless: true })
    t.after(async () => {
      await browser.close()
      await instance.close()
      rmSync(dir, { recursive: true, force: true })
    })
    const origin = await listen(instance.server)
    const s = instance.store
    const page = await browser.newPage({ viewport: { width: 1440, height: 820 } })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (!['http:', 'https:'].includes(url.protocol) || url.origin === origin) return route.continue()
      errors.push('Unexpected page request ' + url.origin)
      return route.abort()
    })
    const capture = async (name: string) => {
      if (process.env.OPENDAWN_TEST_SCREENSHOTS !== '1') return
      mkdirSync('.local/qa/live', { recursive: true })
      await page.screenshot({ path: '.local/qa/live/' + name + '.png', animations: 'disabled' })
    }
    await page.goto(origin)
    const composer = page.locator('.chat .composer')
    await composer
      .locator('textarea')
      .fill(
        'Read https://example.com/ and write a short report under 60 words about what this page says. Use only this page as evidence.',
      )
    await composer.getByRole('button', { name: 'Send message', exact: true }).click()
    const approval = page.locator('.approval-card')
    await approval.waitFor()
    await capture('approval')
    assert.equal(calls, 0)
    const action = s.all('approvals').at(-1)!.action
    assert.deepEqual(action, { type: 'open_browser', url: 'https://example.com/' })
    const review = page.waitForResponse((r) => r.url().endsWith('/decide') && r.request().method() === 'POST')
    await approval.getByRole('button', { name: 'Allow once', exact: true }).click()
    assert.equal((await review).status(), 200)
    await idle(s, 135000)
    const last = s.all('messages').at(-1)!
    assert.equal(last.status, 'done', last.error)
    assert.ok(last.artifact, last.text)
    const file = s.need('artifacts', last.artifact)
    const body = version(s, file.id).body
    assert.equal(calls, 1)
    assert.match(body, /documentation|illustrative/i)
    assert.equal(file.webSources?.[0]?.url, 'https://example.com/')
    assert.match(body, /## Sources[\s\S]*example\.com/)
    await page.locator('.file-tile').first().waitFor()
    await capture('web')
    await page.locator('.file-tile').first().click()
    const panel = page.locator('.file-panel')
    await panel.locator('.paper-content h1').waitFor()
    assert.equal(await panel.locator('.paper-content a').last().getAttribute('href'), 'https://example.com/')
    await panel.getByRole('button', { name: 'File sources' }).click()
    assert.equal(await page.locator('.file-sources a').first().getAttribute('href'), 'https://example.com/')
    await capture('web-document')
    await page.keyboard.press('Escape')
    await panel.getByRole('button', { name: 'Edit', exact: true }).click()
    await panel.locator('.tiptap').waitFor()
    assert.deepEqual(errors, [])
  },
)
