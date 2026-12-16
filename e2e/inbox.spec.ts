import { test, expect, button, sendMessage, closeDialog } from './fixture.ts'
import { mainId } from '../shared/app.ts'
import { writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

test('triage, reopen and draft from a local inbox without changing any email', async ({ page, opendawn }) => {
  let reads = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/inbox') reads++
  })
  const dir = opendawn.instance.worker.kit.inboxPath
  const write = (name: string, subject: string, body: string) => {
    const file = join(dir, name + '.eml')
    writeFileSync(
      file,
      [
        'From: Priya Shah <priya@example.com>',
        'To: alex@example.org',
        'Subject: ' + subject,
        'Date: ' + new Date().toUTCString(),
        '',
        '' + body,
      ].join('\r\n'),
      { flag: 'wx' },
    )
    return file
  }
  const path = write('quote', 'Venue quote', 'Can you confirm the catering?')
  write('updates', 'December newsletter', 'Unsubscribe from this weekly digest.')
  await sendMessage(page, "Clear out anything in my inbox that I don't need to read.")
  await page.locator('.message-card').filter({ hasText: 'Review inbox' }).click()
  const panel = page.getByRole('dialog', { name: 'Review inbox' })
  await expect(panel.locator('article')).toHaveCount(2)
  await panel.getByRole('button', { name: /^Updates/ }).click()
  await expect(panel.locator('article')).toHaveCount(1)
  await panel.getByRole('checkbox', { name: 'Select all shown' }).check()
  await button(panel, 'Mark done (1)').click()
  await expect(panel).toContainText('Nothing here')
  expect(reads).toBe(1)
  await closeDialog(page)
  await page.reload()
  await button(page, 'Add to chat').click()
  await page.getByRole('menuitem', { name: 'Review inbox' }).click()
  await panel.getByRole('button', { name: /^Done/ }).click()
  await panel.locator('article button').first().click()
  await expect(panel).not.toContainText('Archive in Gmail')
  await button(panel.locator('article'), 'Reopen').click()
  await expect(panel).toContainText('Nothing here')
  await panel.getByRole('button', { name: /^Attention/ }).click()
  await expect(panel.locator('article')).toHaveCount(1)
  await panel.locator('article button').first().click()
  expect(reads).toBe(2)
  expect(opendawn.log).toHaveLength(0)
  await button(panel, 'Draft reply').click()
  await expect(page.locator('.task-detail .approval-card')).toContainText('priya@example.com')
  expect(opendawn.log).toHaveLength(1)
  expect(existsSync(path)).toBe(true)
  expect((await opendawn.api()).approvals.every((a) => a.state === 'pending')).toBe(true)
})

test('phone inbox can start empty, load opt-in examples and reach every action', async ({ page, opendawn }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await sendMessage(page, 'Triage my inbox')
  await page.locator('.message-card').filter({ hasText: 'Review inbox' }).click()
  const panel = page.getByRole('dialog', { name: 'Review inbox' })
  await expect(panel).toContainText('No recent mail')
  await expect.poll(() => panel.evaluate((el) => el.getBoundingClientRect().width)).toBe(320)
  await button(panel, 'Try examples').click()
  const row = panel.locator('article').first()
  await expect(row).toContainText('Venue quote')
  await row.locator('button').first().click()
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await button(panel, 'Open email').click()
  await expect(page.getByRole('dialog')).toContainText('optional catering')
  expect(opendawn.log.length).toBe(0)
})

test('weekly recap jumps back to the original message without AI completion', async ({ page, opendawn }) => {
  const id = opendawn.instance.store.addMessage({
    role: 'user',
    text: 'I promised to check on the picnic table before Friday.',
    channel: mainId,
  }).id
  await sendMessage(page, 'List what I committed to this week.')
  const summary = page.locator('.chat [data-brief]')
  await expect(summary).toContainText('picnic table')
  await summary.locator('.brief-chip').first().click()
  await expect(page.locator('[data-message="' + id + '"]')).toHaveClass(/highlight/)
  expect(opendawn.log.length).toBe(0)
})
