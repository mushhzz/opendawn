import { test, expect, button, field, sendMessage, settings } from './fixture.ts'
import { join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'

test('later, undo, edit, then approve one local file with the reviewed contents', async ({ page, opendawn }) => {
  const state = await opendawn.api()
  const inbox = state.connectors.find((c) => c.builtin === 'inbox')!
  const path = join(inbox.path!, 'original.md')
  const edited = join(inbox.path!, 'revised.md')
  await sendMessage(page, 'Save this note as original.md in my local inbox.')
  const card = page.locator('.chat .approval-card')
  await expect(card).toContainText('First draft')
  expect(existsSync(path)).toBe(false)
  await button(card, 'Later').click()
  await expect(card).toContainText('Saved for later')
  await page.reload()
  await button(card, 'Review').click()
  await button(card, 'Edit').click()
  await field(page, 'File name').fill('revised.md')
  await field(page, 'Contents').fill('Confirmed by the editor.')
  await button(page, 'Save changes').click()
  await expect(card).toContainText('Confirmed by the editor.')
  expect(existsSync(edited)).toBe(false)
  await button(card, 'Create file').click()
  await expect.poll(async () => (await opendawn.api()).approvals[0].state).toBe('approved')
  expect(existsSync(edited)).toBe(true)
  expect(readFileSync(edited, 'utf8')).toBe('Confirmed by the editor.')
  expect(existsSync(path)).toBe(false)
  await expect(card).toHaveClass(/closed/)
  expect((await opendawn.api()).approvals[0].state).toBe('approved')
})

test('local drafts can be downloaded, deferred, rediscovered in a brief and declined', async ({ page, opendawn }) => {
  await sendMessage(page, 'Draft an email to colleague@example.org about the conference.')
  const card = page.locator('.approval-card').first()
  await expect(card).toContainText('colleague@example.org')
  await expect(card.locator('.mail-summary')).not.toContainText('Choose recipient')
  await expect(page.locator('.chat')).not.toContainText('Add a recipient')
  await expect(button(card, 'Connect Gmail')).toBeVisible()
  await expect(button(card, 'Send')).toHaveCount(0)
  const download = page.waitForEvent('download')
  await button(card, 'Download draft').click()
  const draft = await download
  expect(draft.suggestedFilename()).toMatch(/\.eml$/)
  expect(readFileSync(await draft.path(), 'utf8')).toContain('colleague@example.org')
  await button(card, 'Later').click()
  await expect(card).toContainText('Saved for later')
  await sendMessage(page, 'Give me my morning brief')
  const nudge = page.locator('.chat .file-tile').filter({ hasText: 'Email draft' })
  await expect(nudge).toHaveCount(1)
  await nudge.click()
  const review = page.locator('.task-detail .approval-card')
  await expect(button(review, 'Decline')).toBeVisible()
  await button(review, 'Decline').click()
  await expect(review).toContainText('Declined')
  await expect(nudge).toHaveCount(0)
  expect((await opendawn.api()).approvals[0].state).toBe('declined')
})

test('models, online opt-in, custom rules, a reusable skill and theme persist across reload', async ({
  page,
  opendawn,
}) => {
  await settings(page, 'General')
  await button(page, 'Dark theme').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await button(page, 'Wide').click()
  await button(page, 'Reduced').click()
  await field(page, 'Personal instructions').fill('State assumptions')
  await button(page, 'Save').click()
  await button(page.locator('.pref-nav'), 'Models').click()
  await page.locator('.model-choice').filter({ hasText: 'Codex' }).click()
  await expect(button(page, 'Use model')).toBeDisabled()
  await page.getByRole('checkbox').check()
  await button(page, 'Use model').click()
  await expect.poll(async () => (await opendawn.api()).settings.model.provider).toBe('codex')
  await page.locator('.model-choice').filter({ hasText: 'Ollama' }).click()
  await button(page, 'Use model').click()
  await expect.poll(async () => (await opendawn.api()).settings.model.provider).toBe('ollama')
  await button(page.locator('.pref-nav'), 'Rules').click()
  await button(page, 'Add a rule').click()
  await field(page, 'Add a rule').fill('Do not invent addresses.')
  await button(page, 'Save').click()
  await expect(page.locator('.saved-note')).toContainText('Do not invent addresses.')
  await button(page.locator('.pref-nav'), 'Skills').click()
  await button(page, 'Add a skill').click()
  await field(page, 'Name').fill('Summarize')
  await field(page, 'Instructions').fill('Write exactly two bullet points.')
  await button(page, 'Save').click()
  await button(page, 'Use Summarize').click()
  await expect(page.locator('.reply-chip')).toContainText('Summarize')
  await sendMessage(page, 'Summarize these notes')
  await expect.poll(() => opendawn.log.length).toBe(1)
  expect(opendawn.log[0].system).toContain('Do not invent addresses.')
  expect(opendawn.log[0].system).toContain('Write exactly two bullet points.')
  expect(opendawn.log[0].system).toContain('State assumptions')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced')
  await expect(page.locator('.composer')).toHaveCSS('width', '1082px')
})

test('brief sources, preparation action, deliberate browser decline and no external request', async ({
  page,
  opendawn,
}) => {
  await opendawn.api('connectors/folder', 'POST', { builtin: 'examples' })
  await sendMessage(page, 'Give me my morning brief')
  await expect(page.locator('.brief-actions')).toContainText('Venue quote')
  await page.locator('.brief-chip').filter({ hasText: 'Venue quote' }).click()
  await expect(page.getByRole('dialog')).toContainText('catering')
  await button(page, 'Close source').click()
  const firstSource = page.locator('.inline-source').first()
  const firstTitle = (await opendawn.api()).messages.find((m) => m.sources?.length)!.sources![0].title
  await expect(firstSource).toHaveAccessibleName('Source 1, ' + firstTitle)
  await firstSource.click()
  await expect(page.getByRole('dialog')).toContainText(firstTitle)
  await button(page, 'Close source').click()
  await page.locator('.sources-row button').filter({ hasText: 'Venue quote' }).click()
  await expect(page.getByRole('dialog')).toContainText('catering')
  await button(page, 'Close source').click()
  await page.locator('.brief-actions button').filter({ hasText: 'Draft reply' }).click()
  await expect(page.locator('.task-detail .approval-card')).toContainText('priya@example.com')
  await button(page.locator('.task-detail'), 'Decline').click()
  await button(page, 'Close task').click()
  await sendMessage(page, 'Open https://example.org/ and summarize it')
  const access = page.locator('.approval-card').filter({ hasText: 'example.org/' })
  await expect(access).toBeVisible()
  const heading = page.locator('.message:has(.approval-card) .task-link').last()
  await expect(heading.locator('svg')).toHaveCSS('width', '14px')
  const title = heading.locator('.truncate')
  await expect(title).toBeVisible()
  expect((await title.boundingBox())?.width || 0).toBeGreaterThan(120)
  await button(access, 'Decline').click()
  await expect(access).toContainText('Declined')
  expect((await opendawn.api()).approvals.every((a) => a.state === 'declined')).toBe(true)
})

test('privacy reset needs exact confirmation and clears local workspace data', async ({ page, opendawn }) => {
  await sendMessage(page, 'Remember that my test colour is ochre.')
  await expect.poll(async () => (await opendawn.api()).notes.length).toBe(1)
  await settings(page, 'Account')
  const result = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Export' }).click()
  const bundle = JSON.parse(readFileSync(await (await result).path(), 'utf-8'))
  expect(bundle.notes[0].body).toContain('ochre')
  expect(bundle).not.toHaveProperty('credentials')
  await button(page, 'Reset').click()
  const erase = button(page, 'Delete workspace data')
  await expect(erase).toBeDisabled()
  await page.locator('.reset-prompt input').fill('DELETE')
  await erase.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.workspace')).toBeVisible()
  expect((await opendawn.api()).notes).toHaveLength(0)
  expect((await opendawn.api()).tasks).toHaveLength(3)
})

test('addresses from the email body stay out of To and Cc until edited', async ({ page, opendawn }) => {
  await sendMessage(page, 'Draft an email to Maya saying “Ask for our menu at info@example.org.”')
  const card = page.locator('.approval-card').last()
  await expect(card.locator('.mail-summary')).toContainText('Choose recipient')
  await expect(card.locator('.mail-summary')).not.toContainText('info@example.org')
  await expect(card.locator('.review-preview')).toContainText('info@example.org')
  await button(card, 'Edit').click()
  const dialog = page.getByRole('dialog')
  await field(dialog, 'To').fill('maya@example.net')
  await button(dialog, 'Save changes').click()
  await expect(card.locator('.mail-summary')).toContainText('maya@example.net')
  await expect(card.locator('.mail-summary')).not.toContainText('Choose recipient')
  await expect(button(card, 'Send')).toHaveCount(0)
  expect((await opendawn.api()).approvals[0].state).toBe('pending')
})

test('a missing local model is shown separately from a running service and switching requires confirmation', async ({
  page,
  opendawn,
}) => {
  await page.route('**/api/models', (route) =>
    route.fulfill({
      json: [
        {
          id: 'ollama',
          name: 'Ollama',
          local: true,
          available: true,
          supportsImages: true,
          detail: 'Runs on this computer',
          models: ['sample:1b'],
          defaultModel: 'sample:1b',
        },
      ],
    }),
  )
  await settings(page, 'Models')
  const ollama = page.locator('.model-choice').filter({ hasText: 'Ollama' })
  await expect(ollama).toContainText('qwen3.5:4b is unavailable')
  await expect(ollama).toContainText('Model missing')
  await expect(ollama).not.toContainText('Ready')
  await button(page, 'Choose sample:1b').click()
  expect((await opendawn.api()).settings.model.model).toBe('qwen3.5:4b')
  await button(page, 'Use model').click()
  await expect.poll(async () => (await opendawn.api()).settings.model.model).toBe('sample:1b')
  await expect(ollama).toContainText('Ready')
  await expect(ollama).not.toContainText('Model missing')
  expect(opendawn.log).toEqual([])
})
