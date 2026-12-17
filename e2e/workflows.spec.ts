import { button, closeDialog, expect, field, item, sendMessage, test } from './fixture.ts'

test('teach a workflow, reopen by name and review fresh inputs before starting', async ({ page, opendawn }) => {
  await button(page, 'Add to chat').click()
  await item(page, 'Workflows').click()
  await button(page, 'Teach a workflow').click()
  await button(page, 'Start blank').click()
  await field(page, 'Workflow name').fill('Cedar update')
  await field(page, 'Instructions for step 1').fill(
    'Summarize the status of {{client}} and identify missing information.',
  )
  await button(page, 'Save workflow').click()
  await expect(page.getByRole('dialog', { name: 'Run workflow' })).toBeVisible()
  await closeDialog(page)
  await page.reload()
  await sendMessage(page, 'Run my Cedar update workflow')
  await button(page, 'Run workflow').click()
  const form = page.getByRole('dialog', { name: 'Run workflow' })
  await field(form, 'client').fill('Juniper')
  await expect(form).toContainText('the status of Juniper')
  await button(form, 'Review plan').click()
  const review = page.getByRole('dialog', { name: 'Review plan' })
  await expect(button(review, 'Start goal')).toBeVisible()
  expect(opendawn.log).toHaveLength(0)
  const state = await opendawn.api()
  expect(state.approvals).toHaveLength(0)
  expect(state.messages.find((m) => m.goal)?.goal?.steps[0].instruction).toContain('Juniper')
})
