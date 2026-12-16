import { test, expect, button, field, sendMessage } from './fixture.ts'
import { mainId } from '../shared/app.ts'

test('a long history stays navigable while a reply streams without reloading every message', async ({
  page,
  opendawn,
}) => {
  const s = opendawn.instance.store
  const first = Date.now() - 600 * 60000
  s.atomic(() => {
    for (let i = 1; i <= 512; i++)
      s.addMessage({
        channel: mainId,
        role: i % 2 ? 'user' : 'assistant',
        text: 'Entry #' + i + ' · Sample history for this week. ' + 'Notes and decisions. '.repeat(8),
        createdAt: first + i * 60000,
      })
  })
  await page.reload()
  const messages = page.locator('.chat [data-message]')
  await expect(messages.last()).toContainText('Entry #512')
  expect(await messages.count()).toBeLessThanOrEqual(70)
  const scroller = page.locator('.chat .transcript')
  const latest = messages.last()
  await expect(latest).toBeInViewport()
  await scroller.evaluate((el) => (el.scrollTop = 10))
  await expect(messages.first()).toContainText('Entry #385')
  const preserved = messages.filter({ hasText: 'Entry #449' })
  await expect(preserved).toBeInViewport()
  await page.keyboard.press('Control+k')
  await field(page, 'Search everything').fill('Entry #130')
  await page.keyboard.press('Enter')
  await expect(messages.filter({ hasText: 'Entry #130' })).toBeInViewport()
  await expect(button(page, 'Load newer messages')).toBeVisible()
  await button(page, 'Scroll to bottom').click()
  await expect(latest).toBeInViewport()
  await expect(latest).toContainText('Entry #512')
  let requests = 0
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/state') requests++
  })
  await sendMessage(page, 'History stream test')
  await expect(latest).toContainText('Part 3.')
  await expect(latest).not.toContainText('History stream finished.')
  const readsBefore = requests
  await expect(latest).toContainText('Part 10.')
  expect(requests - readsBefore).toBeLessThanOrEqual(1)
  await expect(latest).toContainText('History stream finished.')
  await expect(latest).toBeInViewport()
  await page.reload()
  await expect(latest).toContainText('History stream finished.')
})
