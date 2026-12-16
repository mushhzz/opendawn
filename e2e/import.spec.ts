import { test, expect, button, field, sendMessage } from './fixture.ts'
import write from 'write-excel-file/node'
import { readFileSync } from 'node:fs'

test('Make previews a single selected sheet, persists a copy and leaves no uploaded workbook behind', async ({
  page,
  opendawn,
}) => {
  const workbook = await write([
    {
      sheet: 'Sydney',
      data: [
        [{ value: 'Team' }, { value: 'Seats' }],
        [{ value: 'Garden' }, { value: 40 }],
      ],
    },
    {
      sheet: 'Melbourne',
      data: [
        [{ value: 'Team' }, { value: 'Seats' }],
        [{ value: 'Coast' }, { value: 32 }],
      ],
    },
  ]).toBuffer()
  await button(page, 'Make').click()
  await button(page, 'Import a file').click()
  const dialog = page.getByRole('dialog', { name: 'Import a copy' })
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'Workshops.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: workbook,
  })
  const sample = dialog.getByRole('region', { name: 'File preview' })
  await expect(sample).toContainText('Garden')
  await dialog.getByRole('combobox', { name: 'Worksheet' }).selectOption({ label: 'Melbourne' })
  await expect(sample).toContainText('Coast')
  await expect(sample).not.toContainText('Garden')
  expect((await opendawn.api()).attachments).toHaveLength(0)
  expect((await opendawn.api()).artifacts).toHaveLength(0)
  await field(dialog, 'Copy name').fill('Melbourne seats')
  await button(dialog, 'Create copy').click()
  const panel = page.locator('.file-panel')
  await expect(panel.locator('.file-name')).toContainText('Melbourne seats')
  await button(panel, 'Edit').click()
  await expect(field(panel, 'B2')).toHaveValue('32')
  await field(panel, 'B2').fill('42')
  await button(panel, 'Save').click()
  await expect(panel).toContainText('Version 2')
  await page.reload()
  await button(panel, 'Edit').click()
  await expect(field(panel, 'B2')).toHaveValue('42')
  expect((await opendawn.api()).attachments).toHaveLength(0)
  expect(opendawn.log).toHaveLength(0)
})

test('existing attachments can be opened from chat on a small screen without changing the original', async ({
  page,
  opendawn,
}) => {
  const text = '# Onsite notes\n\nPin this detail for Thursday.'
  await page.setViewportSize({ width: 320, height: 650 })
  await page
    .locator('.composer-area input[type=file]')
    .first()
    .setInputFiles({ name: 'Notes.md', mimeType: 'text/markdown', buffer: Buffer.from(text) })
  await expect(page.locator('.file-block')).toBeVisible()
  await sendMessage(page, 'What do you think?')
  await expect(page.locator('.chat')).toContainText('All done.')
  await button(page, 'Import Notes.md into Make').click()
  const dialog = page.getByRole('dialog', { name: 'Import a copy' })
  await expect(dialog.getByRole('region', { name: 'File preview' })).toContainText('Thursday.')
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const downloaded = page.waitForEvent('download')
  await dialog.getByRole('link', { name: 'Original' }).click()
  expect(readFileSync(await (await downloaded).path(), 'utf8')).toBe(text)
  await button(dialog, 'Create copy').click()
  await expect(page.locator('.paper-content h1')).toHaveText('Onsite notes')
  expect((await opendawn.api()).attachments).toHaveLength(1)
  expect(opendawn.log).toHaveLength(1)
})

test('cancelled or unsupported imports create no files or model requests', async ({ page, opendawn }) => {
  await button(page, 'Make').click()
  await button(page, 'Import a file').click()
  const dialog = page.getByRole('dialog', { name: 'Import a copy' })
  const upload = dialog.locator('input[type=file]')
  await upload.setInputFiles({
    name: 'Unrelated.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('test'),
  })
  await expect(dialog.getByRole('alert')).toContainText('Choose a Word')
  await expect(button(dialog, 'Create copy')).toBeDisabled()
  await upload.setInputFiles({ name: 'Test.txt', mimeType: 'text/plain', buffer: Buffer.from('Private notes') })
  await expect(dialog.getByRole('region', { name: 'File preview' })).toContainText('Private notes')
  await button(dialog, 'Cancel').click()
  expect((await opendawn.api()).attachments).toHaveLength(0)
  expect((await opendawn.api()).artifacts).toHaveLength(0)
  expect(opendawn.log).toHaveLength(0)
})
