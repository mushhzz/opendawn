import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import { test, expect, button, item, field } from './fixture.ts'

test('a reviewed tab excerpt reaches the chat model without a site visit or any unchecked labels', async ({
  page,
  opendawn,
}) => {
  test.setTimeout(75_000)
  const selection = {
    format: 'opendawn-tab-v1',
    url: 'https://studio.example.org/',
    title: 'Sample studio',
    text: 'Fictional studio opens every weekday.',
    labels: ['Public program', 'Unselected draft notes'],
  }
  await button(page, 'Add to chat').click()
  await item(page, 'Share a tab').click()
  const dialog = page.getByRole('dialog', { name: 'Share a tab' })
  await dialog.getByText('Get the extension', { exact: true }).click()
  const [archive] = await Promise.all([
    page.waitForEvent('download'),
    button(dialog, 'Download extension').click(),
  ])
  const files = unzipSync(await readFile(await archive.path()))
  const assets = ['capture.js', 'icon.png', 'manifest.json', 'popup.css', 'popup.html', 'popup.js']
  expect(Object.keys(files).sort()).toEqual(assets)
  for (const name of assets)
    expect(Buffer.from(files[name]).equals(await readFile('browser-extension/' + name)), name).toBe(true)
  await field(dialog, 'Selection from extension').fill(JSON.stringify(selection))
  await button(dialog, 'Review selection').click()
  await expect(dialog.getByRole('region', { name: 'Selected tab text' })).toHaveText(selection.text)
  await expect(dialog).toContainText('Approved for local models only.')
  await dialog.getByRole('checkbox', { name: selection.labels[0] }).check()
  await field(dialog, 'Your request').fill('When can I visit this studio?')
  expect(opendawn.log).toHaveLength(0)
  expect((await opendawn.api()).messages.some((m) => m.searchReading)).toBe(false)
  await button(dialog, 'Send to chat').click()
  await expect.poll(() => opendawn.log.length).toBe(1)
  const prompt = JSON.stringify(opendawn.log[0].messages)
  expect(prompt).toContain(selection.text)
  expect(prompt).toContain(selection.labels[0])
  expect(prompt).not.toContain(selection.labels[1])
  const citation = page.locator('.db-citations')
  await citation.locator('summary').press('Enter')
  await expect(citation).toContainText('Shared tab selection · ' + selection.title)
  await expect(citation).toContainText(selection.url)
  await expect(citation.locator('a')).toHaveCount(0)
  const state = await opendawn.api()
  expect(state.messages.find((m) => m.searchReading)?.webSources).toEqual([
    { title: 'Shared tab selection · ' + selection.title, url: selection.url },
  ])
  expect(state.approvals).toHaveLength(0)
  expect(opendawn.instance.worker.browser.status().mode).toBe('closed')
})
