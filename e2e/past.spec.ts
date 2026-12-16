import { test, expect, button, field, sendMessage, settings, closeDialog } from './fixture.ts'

const sample = [
  {
    uuid: '123',
    name: 'Orchard plans',
    chat_messages: [
      { sender: 'human', text: 'What should I grow?' },
      {
        sender: 'assistant',
        content: [
          { type: 'thinking', text: 'Hidden text' },
          { type: 'text', text: 'Grow apricots and plums in the orchard.' },
        ],
      },
    ],
  },
  { uuid: '321', name: 'Travel notes', chat_messages: [{ sender: 'human', text: 'Private itinerary' }] },
]

test('preview, import selected chats, search, continue with an attributed reference, then delete', async ({
  page,
  opendawn,
}) => {
  await settings(page, 'Memory')
  await button(page, 'Import chats').click()
  const dialog = page.locator('.past-dialog')
  await expect(dialog).toContainText('No past chats')
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'conversations.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(sample)),
  })
  await expect(dialog.getByRole('checkbox')).toHaveCount(2)
  expect((await opendawn.api()).pastCount).toBe(0)
  await dialog.getByText('Orchard plans', { exact: true }).click()
  await expect(dialog).toContainText('Grow apricots')
  await expect(dialog).not.toContainText('Hidden text')
  await button(dialog, 'Select chat').click()
  await expect(dialog).toContainText('1 selected')
  await button(dialog, 'Import').click()
  await expect(dialog).toContainText('Orchard plans')
  await expect(dialog).not.toContainText('Private itinerary')
  await expect.poll(async () => (await opendawn.api()).pastCount).toBe(1)
  await closeDialog(page)
  expect(opendawn.log).toHaveLength(0)
  await page.keyboard.press('Control+k')
  await field(page, 'Search everything').fill('apricot')
  await page.getByRole('option').filter({ hasText: 'Orchard plans' }).click()
  await button(dialog, 'Continue in chat').click()
  await expect(page.locator('.chat .reply-chip')).toContainText('Orchard plans')
  await sendMessage(page, 'What fruit did we discuss?')
  await expect(page.locator('.chat .sources-row')).toContainText('Orchard plans')
  expect(opendawn.log[0].messages.at(-1)?.content).toContain('Grow apricots')
  expect(JSON.stringify(opendawn.log)).not.toContain('Private itinerary')
  await settings(page, 'Memory')
  await page.getByRole('switch', { name: 'Reference imported chats' }).click()
  await closeDialog(page)
  await sendMessage(page, 'What was the orchard plan?')
  await expect(page.locator('.chat .sources-row')).toHaveCount(2)
  await page.locator('.chat .sources-row button').last().click()
  await button(dialog, 'Remove past chat').click()
  await button(dialog, 'Remove chat').click()
  await expect(dialog).toContainText('No past chats')
  await closeDialog(page)
  await expect(page.locator('.chat .sources-row')).toHaveCount(0)
  expect((await opendawn.api()).settings.referencePast).toBe(false)
  expect((await opendawn.api()).pastCount).toBe(0)
})
