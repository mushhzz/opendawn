import { randomUUID } from 'node:crypto'
import { test, expect, settings, button, closeDialog } from './fixture.ts'
import { prepare } from '../server/reviews.ts'
import { mainId } from '../shared/app.ts'

test('a checked calendar rule stops a pending event in chat without disabling edits or declines', async ({
  page,
  opendawn,
}) => {
  const { store, worker } = opendawn.instance
  store.meta('preferences', { ...store.settings, timezone: 'Australia/Melbourne' })
  worker.kit.propose = (action) => ({
    action,
    id: randomUUID(),
    signature: 'fixture',
    createdAt: new Date().toISOString(),
    title: 'Review workshop',
    preview: 'Workshop at 8:30 am',
  })
  worker.kit.executeApproved = async () => {
    throw new Error('No call is expected.')
  }
  const a = prepare(store, worker.kit, mainId, undefined, {
    type: 'create_event',
    connectorId: 'synthetic',
    title: 'Workshop',
    start: '2026-12-17T21:30:00Z',
    end: '2026-12-17T21:45:00Z',
  })
  store.addMessage({ channel: mainId, role: 'assistant', text: 'Please review.', approval: a.id })
  await page.reload()
  const card = page.locator('.approval-card')
  await expect(button(card, 'Create event')).toBeEnabled()
  await settings(page, 'Rules')
  await button(page, 'Never schedule a meeting before 9 AM').click()
  const check = page.locator('.rule-limit input')
  await expect(check).toBeChecked()
  await expect(page.locator('.rule-limit')).toContainText('09:00 (Australia/Melbourne)')
  await button(page, 'Save').click()
  await expect(page.locator('.saved-note')).toContainText('Checked before approval')
  await closeDialog(page)
  await expect(button(card, 'Create event')).toBeDisabled()
  await expect(button(card, 'Edit')).toBeEnabled()
  await expect(card).toContainText('Blocked by your rule')
  await button(card, 'Review rules').click()
  await page.locator('.saved-note .note-summary').click()
  await check.uncheck()
  await button(page, 'Save').click()
  await expect(page.locator('.saved-note')).toContainText('Model guidance')
  await closeDialog(page)
  await expect(button(card, 'Create event')).toBeEnabled()
  await button(card, 'Decline').click()
  await expect.poll(async () => (await opendawn.api()).approvals[0].state).toBe('declined')
  expect(opendawn.log).toHaveLength(0)
})
