import { AxeBuilder } from '@axe-core/playwright'
import { join } from 'node:path'
import { mainId } from '../shared/app.ts'
import { entity } from '../server/store.ts'
import type { Connector } from '../shared/connectors.ts'
import { test, expect, button, item, sendMessage, settings, closeDialog } from './fixture.ts'

const day = 86_400_000
test('a quiet commitment appears once in the brief and can be followed, deferred and closed', async ({
  page,
  opendawn,
}) => {
  const { store, worker } = opendawn.instance
  const original = store.addMessage({
    role: 'user',
    channel: mainId,
    text: 'I’ll book the room for the printmaking workshop.',
    createdAt: Date.now() - 3 * day,
  })
  await settings(page, 'Notifications')
  const toggle = page.getByRole('switch', { name: 'Follow up on commitments' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await closeDialog(page)
  await sendMessage(page, 'Give me my morning brief.')
  const card = page.getByRole('region', { name: 'Follow-up' })
  await expect(card).toContainText('Still on your list?')
  await expect(card).toContainText('book the room')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 340, height: 740 })
  await expect
    .poll(() => page.locator('.sidebar').evaluate((el) => el.getBoundingClientRect().right))
    .toBeLessThanOrEqual(1)
  await page.evaluate(() => document.fonts.ready)
  await expect(card).toBeInViewport()
  expect(
    await card.evaluate(
      (e) => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= innerWidth,
    ),
  ).toBe(true)
  if (process.env.OPENDAWN_QUIET_SHOTS && page.context().browser()?.browserType().name() === 'chromium')
    await page.screenshot({ path: join(process.env.OPENDAWN_QUIET_SHOTS, 'follow-up.png'), caret: 'initial' })
  if (process.env.OPENDAWN_QUIET_AXE) {
    const scan = await new AxeBuilder({ page })
      .include('.check-back')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(scan.violations.map((v) => v.id)).toEqual([])
  }
  await card.locator('.check-origin').click()
  const source = page.locator('[data-message="' + original.id + '"]')
  await expect(source).toBeInViewport()
  await button(card, 'In a day').click()
  await expect(card).toHaveCount(0)
  const changed = store.need('messages', original.id).followCheck!
  expect(changed.at).toBeGreaterThan(Date.now() + day - 60000)
  await page.reload()
  await expect(button(source, 'Cancel follow-up')).toBeVisible()
  await button(source, 'Cancel follow-up').click()
  await expect(source.locator('.follow-note')).toHaveCount(0)
  expect(store.need('messages', original.id).followCheck?.status).toBe('closed')
  await page.setViewportSize({ width: 1160, height: 840 })
  await source.hover()
  await button(source, 'Message options').click()
  await item(page, 'Follow up in two days').click()
  await expect(button(source, 'Cancel follow-up')).toBeVisible()
  const again = store.need('messages', original.id).followCheck!
  expect(again.at).toBeGreaterThan(Date.now() + 2 * day - 60000)
  store.patch('messages', original.id, { followCheck: { ...again, at: Date.now() - 1000 } })
  worker.runRoutine(store.need('routines', 'checkin'), false)
  worker.kick()
  await expect(card).toHaveCount(1)
  await expect(card).toContainText('You asked me to bring this back')
  await button(card, 'Done').click()
  await expect(card).toHaveCount(0)
  expect(opendawn.log.length).toBe(0)
})

test('a sent receipt needs an explicit request and a failed check never reports a quiet Gmail thread', async ({
  page,
  opendawn,
}) => {
  const { store, worker } = opendawn.instance
  const original = worker.kit.list.bind(worker.kit)
  const account: Connector = {
    name: 'Lee',
    kind: 'google',
    id: 'gmail',
    createdAt: '2026-12-01',
    actions: ['send_email'],
    sources: ['mail'],
    google: { services: ['gmail'], sendMail: true },
  }
  worker.kit.list = () => [...original(), account]
  const a = store.put('approvals', {
    ...entity(),
    channel: mainId,
    state: 'approved',
    title: 'Send email from Lee',
    preview: 'Review',
    action: {
      type: 'send_email',
      connectorId: 'gmail',
      to: ['robin@example.org'],
      subject: 'Workshop tickets',
      body: 'Do not copy me into the follow-up.',
    },
    result: { message: 'Message accepted.', id: 'sent1' },
  })
  const m = store.addMessage({ channel: mainId, role: 'assistant', text: 'Email draft', approval: a.id })
  const requests: string[] = []
  worker.kit.threadActivity = async (connection, id) => {
    requests.push(connection + ' ' + id)
    throw new Error('private error')
  }
  await page.reload()
  await button(page, 'Follow up if quiet').click()
  const confirm = page.getByRole('dialog').or(page.getByRole('alertdialog'))
  await expect(confirm).toContainText('IDs, times and labels')
  await button(confirm, 'Check in two days').click()
  await expect(button(page, 'Cancel follow-up')).toBeVisible()
  expect(requests).toEqual([])
  store.patch('messages', m.id, {
    followCheck: { ...store.need('messages', m.id).followCheck!, at: Date.now() - 1000 },
  })
  worker.runRoutine(store.need('routines', 'checkin'), false)
  worker.kick()
  const card = page.getByRole('region', { name: 'Follow-up' })
  await expect(card).toContainText('Couldn’t check the Gmail thread')
  await expect(card).toContainText('Workshop tickets')
  await expect(card).not.toContainText(/Do not copy|private error|No later activity/)
  expect(requests).toEqual(['gmail sent1'])
  expect(opendawn.log).toEqual([])
})
