import { test, expect, button, sendMessage } from './fixture.ts'

test('the quick-start sample flows from an exact chat answer to an offline dashboard and portable HTML', async ({
  page,
  opendawn,
}) => {
  await page.locator('.composer-area input[type=file]').first().setInputFiles('examples/market-sales.csv')
  await expect(page.locator('.composer-area .file-block')).toHaveCount(1)
  await sendMessage(page, 'Which market had the highest sales? Quote the row.')
  await expect(page.locator('.chat')).toContainText('Sydney,East,407,$22380,2.4%')
  await sendMessage(page, 'Build a dashboard for Sales from this CSV, with Region filters.')
  await page.locator('.chat .file-tile').filter({ hasText: 'market sales dashboard' }).click()
  const panel = page.locator('.file-panel')
  const frame = panel.frameLocator('iframe')
  await expect(frame.locator('#total')).toHaveText('$76,802')
  await expect(frame.locator('meter')).toHaveCount(6)
  await expect(frame.getByRole('searchbox')).toBeDisabled()
  const completed = page.waitForEvent('download')
  await button(panel, 'Download file').click()
  await page.getByRole('menuitem', { name: /HTML/ }).click()
  const download = await completed
  expect(download.suggestedFilename()).toMatch(/dashboard\.html$/)
  expect(await download.failure()).toBeNull()
  await button(panel, 'Run').click()
  await button(page, 'Run offline').click()
  const running = panel.locator('.dp-stage img')
  await expect(running).toBeVisible()
  await expect(panel.locator('.dp-report')).toHaveCount(0)
  await button(panel, 'Stop').click()
  await expect(frame.locator('#total')).toHaveText('$76,802')
  expect(opendawn.log).toHaveLength(0)
})
