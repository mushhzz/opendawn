import { test, expect, button, sendMessage } from './fixture.ts'
import { readFileSync } from 'node:fs'

test('a chart follow-up keeps the source rows, starts in the requested type and downloads a PNG', async ({
  page,
  opendawn,
}) => {
  const csv = 'Month,Sales,Costs\nJanuary,456,123\nFebruary,550,144\nMarch,671,181'
  await page
    .locator('.composer-area input[type=file]')
    .first()
    .setInputFiles({
      name: 'Q1.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csv),
    })
  await expect(page.locator('.composer-area .file-block')).toHaveCount(1)
  await sendMessage(page, 'Which month had the highest Sales? Quote the original row.')
  await expect(page.locator('.chat')).toContainText('March,671,181')
  await sendMessage(page, 'Make a line chart of Sales from this CSV.')
  await page.locator('.chat .file-tile').filter({ hasText: 'Q1 chart' }).click()
  const chart = page.locator('.file-chart')
  await expect(chart.locator('canvas')).toBeVisible()
  await expect(button(chart, 'Line')).toHaveAttribute('aria-pressed', 'true')
  await expect(chart.getByLabel('Chart data')).toHaveValue('1')
  const capture = page.waitForEvent('download')
  await button(chart, 'Download chart as PNG').click()
  const png = await capture
  expect(png.suggestedFilename()).toBe('Q1 chart.png')
  const bytes = readFileSync(await png.path())
  expect(bytes.toString('ascii', 1, 4)).toBe('PNG')
  expect(bytes.readUInt32BE(16)).toBeGreaterThan(150)
  await button(page, 'Table').click()
  await expect(page.locator('.file-panel')).toContainText('February')
  await expect(page.locator('.file-panel')).toContainText('550')
  expect(opendawn.log).toHaveLength(0)
  await page.reload()
  await expect(button(chart, 'Line')).toHaveAttribute('aria-pressed', 'true')
  await expect(chart.getByLabel('Chart data')).toHaveValue('1')
})
