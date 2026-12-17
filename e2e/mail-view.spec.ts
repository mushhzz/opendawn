import { mock } from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { button, expect, item, test } from './fixture.ts'
import { mainId } from '../shared/app.ts'
import { gmailInStore, headers } from '../tests/gmail-reply-fixture.ts'
import { htmlPart, multipart } from '../tests/mail-view-fixture.ts'

for (const width of [1360, 375]) {
  test(
    'a Gmail citation opens formatted, stays offline and keeps its reply target at ' + width,
    async ({ page, opendawn }) => {
      await page.setViewportSize({ width, height: 840 })
      await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: width === 1360 ? 'dark' : 'light' })
      const { store: s } = opendawn.instance
      try {
        const { state, sourceId, account, calls, sends } = gmailInStore(s, mock)
        const title = 'Final print review'
        const extra = `<style>body{display:none}</style><form action="/api/messages"><input autofocus><button>Submit</button></form>
      <script>window.badMail=true</script><iframe src="/api/state"></iframe><meta http-equiv="refresh" content="0;url=/api/state">
      <a href="javascript:alert(1)">Inactive</a><img src="/private-mail-pixel" onerror="window.badMail=true">
      <p style="background:url('/private-mail-pixel');position:fixed">Reference: ${'a'.repeat(150)}</p>`
        const envelope = headers.map((h) => (h.startsWith('Subject:') ? 'Subject: ' + title : h))
        state.original.raw = Buffer.from(
          envelope.join('\r\n') + '\r\n' + multipart(htmlPart.replace('</body>', extra + '</body>')),
        ).toString('base64url')
        s.addMessage({
          role: 'assistant',
          channel: mainId,
          text: 'The print team needs your confirmation.',
          sources: [
            {
              kind: 'mail',
              source: account.name,
              connectorId: account.id,
              id: sourceId,
              title,
              snippet: 'Please confirm.',
              date: new Date().toISOString(),
            },
          ],
        })
        const response = await page.reload()
        expect(response?.headers()['x-dns-prefetch-control']).toBe('off')
        let unexpected = 0
        page.on('request', (r) => {
          if (['/private-mail-pixel', '/api/messages'].includes(new URL(r.url()).pathname)) unexpected++
        })
        await page.locator('.sources-row button').filter({ hasText: title }).click()
        const modal = page.getByRole('dialog', { name: 'Source details' })
        const body = modal.locator('.dp-mail-body')
        await expect(button(modal, 'Formatted')).toHaveAttribute('aria-pressed', 'true')
        await expect(body.locator('strong')).toHaveText('Please confirm these details:')
        await expect(body.locator('li')).toHaveCount(2)
        await expect(body.locator('em')).toHaveText('Friday')
        await expect(body.getByRole('cell', { name: '240' })).toBeVisible()
        await expect(body.locator('blockquote')).toContainText('last print run')
        await expect(body.getByRole('link', { name: 'proofs' })).toHaveAttribute(
          'href',
          'https://example.org/proofs?job=42&v=3',
        )
        await expect(body.getByRole('link')).toHaveCount(1)
        await expect(body.locator('script,style,iframe,input,form,button,meta')).toHaveCount(0)
        await expect(modal).toContainText('Remote images blocked')
        await expect(body.locator('img')).toHaveCount(1)
        await expect.poll(() => body.locator('img').evaluate((im: HTMLImageElement) => im.naturalWidth)).toBe(1)
        await expect(button(modal, 'Copy source text')).toBeVisible()
        const rows = await modal
          .locator('.dp-source-actions button')
          .evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect().top))
        expect(new Set(rows).size).toBe(1)
        await expect(modal.getByRole('link', { name: 'Open original' })).toHaveAttribute(
          'href',
          /^https:\/\/mail.google.com\//,
        )
        for (const el of [modal, modal.locator('.dp-source-body'), body]) {
          expect(await el.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
        }
        if (process.env.OPENDAWN_MAIL_SHOTS)
          await page.screenshot({ path: join(process.env.OPENDAWN_MAIL_SHOTS, 'source-' + width + '.png') })
        await button(modal, 'Plain text').click()
        await expect(modal.locator('.dp-text')).toContainText('*1. Print schedule*')
        await expect(body).toHaveCount(0)
        await button(modal, 'Formatted').click()
        await expect(body.locator('ul')).toBeVisible()
        expect(calls.map((c) => c.method)).toEqual(['GET'])
        expect(await page.evaluate(() => Object.hasOwn(window, 'badMail'))).toBe(false)
        await button(modal, 'Draft reply').click()
        await expect(page.locator('.chat .composer textarea')).toHaveValue(/Draft a reply/)
        await button(page, 'Connected source').click()
        await expect(body.locator('b')).toHaveText('1. Print schedule')
        expect(calls[1].url.href).toBe(calls[0].url.href)
        expect(sends).toHaveLength(0)
        expect(unexpected).toBe(0)
        expect(opendawn.log).toHaveLength(0)
      } finally {
        mock.restoreAll()
      }
    },
  )
}

test('browsing a local email preserves filters and falls back to literal text for plain-only mail', async ({
  page,
  opendawn,
}) => {
  await page.setViewportSize({ width: 320, height: 720 })
  const path = opendawn.instance.worker.kit.inboxPath
  for (const [title, mime] of [
    ['Formatted job', multipart()],
    ['Plain job', 'Content-Type: text/plain\r\n\r\n<b>Leave this literal.</b>'],
  ]) {
    writeFileSync(
      join(path, title + '.eml'),
      ['From: Jo <jo@example.org>', 'Subject: ' + title, 'Date: ' + new Date().toUTCString(), mime].join('\r\n'),
    )
  }
  await button(page, 'Add to chat').click()
  await item(page, 'Add from connected apps').click()
  const modal = page.getByRole('dialog', { name: 'Sources', exact: true })
  await button(modal, 'Email').click()
  await modal.getByText('Formatted job', { exact: true }).click()
  await expect(modal.locator('.dp-mail-body strong')).toBeVisible()
  expect(await modal.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
  await button(modal, 'Back to sources').click()
  await expect(button(modal, 'Email')).toHaveAttribute('aria-pressed', 'true')
  await modal.getByText('Plain job', { exact: true }).click()
  await expect(modal.locator('.dp-text')).toHaveText('<b>Leave this literal.</b>')
  await expect(button(modal, 'Formatted')).toHaveCount(0)
  await button(modal, 'Summarize').click()
  await expect(page.locator('.chat .composer textarea')).toHaveValue(/Summarize/)
  expect(opendawn.log).toHaveLength(0)
})
