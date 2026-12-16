import { expect, test, button, field } from './fixture.ts'
import { mainId } from '../shared/app.ts'
import { entity } from '../server/store.ts'
import type { ModelRequest } from '../shared/providers.ts'
import { AxeBuilder } from '@axe-core/playwright'
import { join } from 'node:path'

const action = {
  type: 'draft_email',
  to: ['lee@example.org'],
  subject: 'Volunteer briefing',
  body: 'Hello Lee,\n\nI wanted to ask if you can join me on Friday at 4 pm. I would appreciate it if you could also bring the guest list.\n\nThanks,\nAlex',
}
const content = 'Can you bring the guest list on Friday at 4 pm?'
const snap = async (page: import('@playwright/test').Page, name: string) => {
  await page.evaluate(() => document.fonts.ready)
  if (process.env.OPENDAWN_MAIL_SHOTS && page.context().browser()?.browserType().name() === 'chromium')
    await page.screenshot({ path: join(process.env.OPENDAWN_MAIL_SHOTS, name + '.png'), caret: 'initial' })
  if (process.env.OPENDAWN_MAIL_AXE) {
    const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(scan.violations.map((item) => [item.id, item.nodes.map((n) => n.target)])).toEqual([])
  }
}

test('mail actions preview only the body, preserve the original until accepted and stay pending', async ({
  page,
  opendawn,
}) => {
  const { worker, store } = opendawn.instance
  const log: ModelRequest[] = []
  worker.stream = async function* (req) {
    log.push(req)
    yield JSON.stringify({ body: content })
  }
  store.put('notes', {
    ...entity(),
    kind: 'skill',
    enabled: true,
    title: 'My tone',
    body: 'Warm and brief. Sign off with Cheers.',
  })
  store.addMessage({ channel: mainId, role: 'user', text: 'Draft a note to Lee about the briefing.' })
  await opendawn.api('approvals', 'POST', { action, channel: mainId })
  await page.reload()
  const card = page.locator('.mail-approval')
  await expect(card).toContainText('guest list')
  await expect(card).toHaveCSS('width', '448px')
  await snap(page, 'mail-review')
  await button(page, 'Shorten').click()
  let modal = page.getByRole('dialog')
  const shorter = field(modal, 'Suggested wording')
  await expect(shorter).toHaveValue('Hello Lee,\n\n' + content + '\n\nThanks,\nAlex')
  expect((await opendawn.api()).approvals[0].action).toEqual(action)
  await button(modal, 'Cancel').click()
  await expect(modal).toHaveCount(0)
  await expect(card).toContainText('I wanted to ask')
  await button(page, 'Personalize my writing').click()
  await modal.getByLabel('Start with a saved skill').selectOption({ label: 'My tone' })
  await expect(field(modal, 'How should it sound?')).toHaveValue(/Warm and brief/)
  await button(modal, 'Preview changes').click()
  await expect(shorter).toHaveValue(/Cheers,\nAlex/)
  await snap(page, 'mail-edit')
  await shorter.fill('Hi Lee,\n\n' + content + '\n\nCheers,\nAlex')
  await button(modal, 'Use this draft').click()
  await expect(modal).toHaveCount(0)
  await expect(card).toContainText('Hi Lee')
  const { approvals } = await opendawn.api()
  expect(approvals).toHaveLength(1)
  expect(approvals[0].state).toBe('pending')
  expect(approvals[0].action).toEqual({ ...action, body: 'Hi Lee,\n\n' + content + '\n\nCheers,\nAlex' })
  expect(log).toHaveLength(2)
  expect(JSON.stringify(log)).not.toMatch(/lee@example|Volunteer briefing|Hello Lee/)
  expect(log[0].messages[0].content).not.toContain('Warm and brief')
  expect(log[1].messages[0].content).toContain('Warm and brief')
})

test('online draft suggestions require recipient approval and fail closed on a newer edit', async ({
  page,
  opendawn,
}) => {
  const { worker, store } = opendawn.instance
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' })
  await page.setViewportSize({ width: 320, height: 715 })
  store.meta('preferences', { ...store.settings, model: { provider: 'codex', model: 'default' } })
  const log: ModelRequest[] = []
  worker.stream = async function* (req) {
    log.push(req)
    yield JSON.stringify({ body: content })
  }
  await opendawn.api('approvals', 'POST', { channel: mainId, action })
  await page.reload()
  const card = page.locator('.mail-approval')
  await expect(card).toContainText('lee@example.org')
  await button(page, 'Shorten').click()
  const modal = page.getByRole('dialog')
  const preview = button(modal, 'Preview changes')
  await expect(preview).toBeDisabled()
  expect(log).toHaveLength(0)
  await modal.getByRole('checkbox', { name: /Allow Codex/ }).check()
  await preview.click()
  await expect(field(modal, 'Suggested wording')).toHaveValue(/guest list/)
  await snap(page, 'mail-mobile')
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  const a = (await opendawn.api()).approvals[0]
  await opendawn.api('approvals/' + a.id, 'PUT', {
    action: { ...action, body: 'Updated in another window.' },
    updatedAt: a.updatedAt,
  })
  await expect(modal).toContainText('email or model has changed')
  await expect(button(modal, 'Use this draft')).toHaveCount(0)
  await button(modal, 'Close').click()
  await expect(card).toContainText('Updated in another window.')
  expect(log).toHaveLength(1)
  expect(log[0].config.provider).toBe('codex')
})
