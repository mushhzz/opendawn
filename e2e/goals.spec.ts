import { test, expect, button, field, item, sendMessage } from './fixture.ts'
import { type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { mockComparison, chooseComparison } from './comparison-fixture.ts'
import type { ModelRequest } from '../shared/providers.ts'
import type { Worker } from '../server/worker.ts'
import { writeFileSync } from 'node:fs'

async function inspect(page: Page, name: string) {
  const target = page.locator('[role="dialog"],.chat .goal-card').last()
  await expect(target).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  expect(await target.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  if (process.env.OPENDAWN_GOAL_SHOTS && page.context().browser()?.browserType().name() === 'chromium')
    await page.screenshot({
      path: join(process.env.OPENDAWN_GOAL_SHOTS, 'goal-' + name + '.png'),
      caret: 'initial',
    })
  if (process.env.OPENDAWN_GOAL_AXE) {
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(results.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  }
}
function respond(
  app: { instance: { worker: Worker }; log: ModelRequest[] },
  options: { web?: boolean; apps?: boolean; slow?: boolean; mail?: boolean } = {},
) {
  let held = options.slow
  app.instance.worker.stream = async function* (req) {
    app.log.push(req)
    const keys = Object.keys(req.jsonSchema?.properties || {})
    if (keys.includes('steps'))
      yield JSON.stringify({
        ...(keys.includes('intent') && { intent: 'create' }),
        title: options.web ? 'Studio pricing comparison' : 'Spring workshop',
        web: !!options.web,
        sources: !!options.apps,
        query: options.apps ? 'workshop' : '',
        steps: [
          { kind: 'analysis', instruction: 'Compare the options and explain the trade-offs.' },
          { kind: 'document', instruction: 'Write a short recommendation for the team.' },
          ...(options.mail ? [{ kind: 'email', instruction: 'Draft a short note.' }] : []),
        ],
      })
    else if (keys.includes('outcome')) yield JSON.stringify({ outcome: 'pass', findings: [] })
    else if (keys.includes('subject'))
      yield JSON.stringify({
        subject: 'Spring workshop',
        body: 'I’d suggest the courtyard for our workshop. It meets our seating needs and includes lunch.',
      })
    else {
      if (held) {
        held = false
        await delay(15000, undefined, { signal: req.signal })
      }
      const document = req.messages[0].content.includes('Current output: Write a document')
      yield (
        (document ? '# ' + (options.web ? 'Studio pricing' : 'Workshop recommendation') + '\n\n' : '') +
        (options.web
          ? 'Cobalt lists AUD $20 per month, billed annually [1]. Violet lists AUD $24 per month, billed annually [5].'
          : 'The courtyard has room for the whole team and includes lunch. The library is too small.' +
            (options.apps ? ' [1]' : ''))
      )
    }
  }
}
test('a local report and draft requested in chat complete inline', async ({ page, opendawn }) => {
  respond(opendawn, { mail: true })
  await sendMessage(
    page,
    'Compare the courtyard and the library for our spring workshop. The courtyard fits everyone and includes lunch. The library is too small. Write a report and draft an email to team@example.org summarizing the recommendation.',
  )
  const card = page.locator('.chat .goal-card')
  await expect(card).toContainText('Ready for review')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(card, 'Review plan')).toHaveCount(0)
  await expect(card.locator('.goal-file')).toHaveCount(1)
  const state = await opendawn.api()
  expect(state.artifacts).toHaveLength(1)
  expect(state.approvals).toHaveLength(1)
  expect(state.approvals[0]).toMatchObject({
    state: 'pending',
    action: { type: 'draft_email', to: ['team@example.org'] },
  })
  await inspect(page, 'direct')
})

test('review an editable goal, choose models, inspect completed files and review an unsent draft', async ({
  page,
  opendawn,
}) => {
  respond(opendawn)
  await button(page, 'Add to chat').click()
  await item(page, 'Start a goal').click()
  await expect(page.getByPlaceholder('Describe the result you want')).toBeVisible()
  await sendMessage(
    page,
    'Compare the courtyard with the library for our spring workshop and write a short report. The library is too small. The courtyard fits everyone and includes lunch.',
  )
  const card = page.locator('.chat .goal-card')
  await expect(button(card, 'Review plan')).toBeVisible()
  await inspect(page, 'ready')
  await button(card, 'Review plan').click()
  const dialog = page.getByRole('dialog', { name: 'Review plan' })
  await expect(dialog).toBeVisible()
  await button(dialog, 'Add step').click()
  await item(page, 'Email draft').click()
  await button(dialog, 'Move step 3 up').click()
  await expect(dialog.getByLabel('Output 2', { exact: true })).toHaveValue('email')
  await button(dialog, 'Move step 2 down').click()
  await field(dialog, 'Instructions for step 3').fill('Write a friendly note for the group. Keep it short.')
  await dialog.getByRole('combobox', { name: 'Final check', exact: true }).selectOption('codex/')
  await expect(button(dialog, 'Start goal')).toBeDisabled()
  await expect(dialog.getByRole('checkbox', { name: /Allow Codex/ })).toBeVisible()
  await dialog.getByRole('combobox', { name: 'Final check', exact: true }).selectOption('ollama/sample:1b')
  await dialog.locator('.modal-body').evaluate((el) => (el.scrollTop = 0))
  await inspect(page, 'edit')
  expect(opendawn.log.length).toBe(1)
  await button(dialog, 'Start goal').click()
  await expect(card).toContainText('Ready for review')
  await expect(card).toContainText('4 of 4 steps')
  await expect(card).toContainText('A second reading found no additional issues.')
  expect(opendawn.log.map((r) => r.config.model)).toEqual([
    'qwen3.5:4b',
    'qwen3.5:4b',
    'qwen3.5:4b',
    'qwen3.5:4b',
    'sample:1b',
  ])
  expect(JSON.stringify(opendawn.log[3].messages)).toContain('friendly note')
  const state = await opendawn.api()
  expect(state.artifacts).toHaveLength(1)
  expect(state.approvals).toHaveLength(1)
  expect(state.approvals[0].state).toBe('pending')
  expect(state.settings.model.model).toBe('qwen3.5:4b')
  await expect(page.locator('.chat')).toContainText('Nothing has been sent.')
  await card.scrollIntoViewIfNeeded()
  await inspect(page, 'complete')
  await button(card, 'Ask about this work').click()
  const task = page.getByRole('region', { name: 'Task details' })
  const reply = task.getByRole('textbox', { name: 'Reply to task' })
  await reply.fill('Which location would suit us better?')
  await reply.press('Enter')
  await expect.poll(() => opendawn.log.length).toBe(6)
  expect(JSON.stringify(opendawn.log[5].messages)).toContain('Completed goal')
  expect(JSON.stringify(opendawn.log[5].messages)).not.toContain('I’d suggest')
  await expect(task).toContainText('The library is too small.')
  expect((await opendawn.api()).artifacts[0].version).toBe(1)
  await task.locator('.goal-file').click()
  await expect(page.locator('.file-panel')).toContainText('whole team')
})
test('a multi-site research plan passes only the selected pricing excerpts into each step and keeps citations with the file', async ({
  page,
  opendawn,
}) => {
  const { sites, restore, visits } = mockComparison()
  try {
    respond(opendawn, { web: true })
    await sendMessage(
      page,
      '/goal Compare pricing from ' + sites.join(' ') + ' and write a report with citations.',
    )
    await expect(page.locator('.chat .composer textarea')).toHaveValue('')
    await expect(page.locator('.chat .commands')).toHaveCount(0)
    const card = page.locator('.chat .goal-card')
    await button(card, 'Review plan').click()
    const editor = page.getByRole('dialog', { name: 'Review plan' })
    await button(editor, 'Choose web sources').click()
    await chooseComparison(page)
    await expect(card).toContainText('Ready for review')
    expect(visits).toEqual(sites.flatMap((site) => [site, site + 'pricing']))
    expect(opendawn.log).toHaveLength(3)
    for (const call of opendawn.log.slice(1)) {
      const prompt = JSON.stringify(call.messages)
      expect(prompt).not.toContain('Unselected landing page')
      for (const site of sites) expect(prompt).toContain(site + 'pricing')
    }
    const data = await opendawn.api()
    expect(data.artifacts[0].webSources?.map((s) => s.url)).toEqual(sites.map((site) => site + 'pricing'))
    await card.locator('summary', { hasText: 'View sources' }).click()
    await expect(card.locator('.goal-references a')).toHaveCount(5)
    await expect(card.locator('.inline-source').last()).toHaveAttribute('href', sites[4] + 'pricing')
    await card.scrollIntoViewIfNeeded()
    await inspect(page, 'sources')
    await card.locator('.goal-file').click()
    await button(page, 'File sources').click()
    await expect(page.locator('.file-sources a')).toHaveCount(5)
  } finally {
    restore()
  }
})
test('a mobile goal can be stopped, steered and resumed with a different model after a reload', async ({
  page,
  opendawn,
}) => {
  await page.setViewportSize({ width: 375, height: 790 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  respond(opendawn, { slow: true, apps: true })
  writeFileSync(
    join(opendawn.instance.worker.kit.inboxPath, 'workshop.txt'),
    'The courtyard includes lunch and fits the group. The library is too small.',
  )
  await sendMessage(page, '/goal Read my inbox, compare workshop options and write a report.')
  const card = page.locator('.chat .goal-card')
  await button(card, 'Review plan').click()
  const editor = page.getByRole('dialog', { name: 'Review plan' })
  await expect(button(editor, 'Start goal')).toBeDisabled()
  await editor.locator('.goal-app-list input').first().check()
  await expect(button(editor, 'Start goal')).toBeEnabled()
  await inspect(page, 'mobile-plan')
  await button(editor, 'Start goal').click()
  await expect.poll(() => opendawn.log.length).toBe(2)
  await button(card, 'Pause goal').click()
  await expect(card).toContainText('Paused')
  await page.reload()
  await button(card, 'Add instructions').click()
  await card
    .getByRole('textbox', { name: 'Instructions for the remaining work' })
    .fill('Mention lunch in the recommendation.')
  await card.getByRole('combobox', { name: 'Work with', exact: true }).selectOption('ollama/sample:1b')
  await inspect(page, 'mobile-pause')
  await button(card, 'Resume goal').click()
  await expect(card).toContainText('Ready for review')
  expect(opendawn.log.at(-1)?.config.model).toBe('sample:1b')
  expect(JSON.stringify(opendawn.log.at(-1)?.messages)).toContain('Mention lunch')
  await expect(card.locator('.goal-file')).toHaveCount(1)
  await inspect(page, 'mobile-done')
})

test('select saved guidance for the work without giving it to the planner', async ({ page, opendawn }) => {
  respond(opendawn)
  await opendawn.api('notes', 'POST', {
    kind: 'skill',
    title: 'Workshop brief',
    body: 'Write concisely in accessible English.',
  })
  await opendawn.api('notes', 'POST', {
    kind: 'memory',
    title: 'Favourite place',
    body: 'Owner prefers the mountains.',
  })
  await page.reload()
  await sendMessage(page, '/goal Write a report about the courtyard.')
  const card = page.locator('.chat .goal-card')
  await button(card, 'Review plan').click()
  const editor = page.getByRole('dialog', { name: 'Review plan' })
  await editor.getByText('Rules, memories and skills', { exact: true }).click()
  await editor.getByRole('checkbox', { name: /Workshop brief/ }).check()
  await expect(editor.locator('.goal-notes')).toContainText('1 selected')
  await button(editor, 'Start goal').click()
  await expect(card).toContainText('Ready for review')
  expect(JSON.stringify(opendawn.log[0])).not.toContain('accessible English')
  expect(JSON.stringify(opendawn.log.slice(1))).toContain('accessible English')
  expect(JSON.stringify(opendawn.log)).not.toContain('prefers the mountains')
})

test('a goal keeps its own worker and reviewer effort without changing workspace defaults', async ({
  page,
  opendawn,
}) => {
  respond(opendawn)
  await page.route('**/api/models', (r) =>
    r.fulfill({
      json: [
        {
          id: 'ollama',
          local: true,
          name: 'Ollama',
          available: true,
          models: ['qwen3.5:4b'],
          defaultModel: 'qwen3.5:4b',
        },
        {
          id: 'codex',
          local: false,
          name: 'Codex',
          available: true,
          models: ['gpt-example'],
          defaultModel: 'gpt-example',
          modelInfo: [{ id: 'gpt-example', name: 'GPT Example', efforts: ['low', 'high'], defaultEffort: 'low' }],
        },
        {
          id: 'claude',
          local: false,
          name: 'Claude Code',
          available: true,
          models: ['default', 'sonnet'],
          defaultModel: 'default',
          modelInfo: [
            { id: 'default', name: 'Default · Sample' },
            { id: 'sonnet', name: 'Sonnet', efforts: ['low', 'medium', 'high'] },
          ],
        },
      ],
    }),
  )
  await button(page, 'Add to chat').click()
  await item(page, 'Start a goal').click()
  await sendMessage(
    page,
    'Compare the courtyard with the library and write a workshop recommendation. The courtyard has room for everyone and includes lunch. The library is too small.',
  )
  const card = page.locator('.chat .goal-card')
  await button(card, 'Review plan').click()
  const dialog = page.getByRole('dialog', { name: 'Review plan' })
  const choose = (name: string) => dialog.getByRole('combobox', { name, exact: true })
  await choose('Work with').selectOption('codex/gpt-example')
  await choose('Work effort').selectOption('high')
  await choose('Final check').selectOption('claude/sonnet')
  await choose('Review effort').selectOption('medium')
  await expect(choose('Work effort')).toHaveValue('high')
  await expect(button(dialog, 'Start goal')).toBeDisabled()
  await dialog.getByRole('checkbox', { name: /Allow Codex/ }).check()
  await button(dialog, 'Start goal').click()
  await expect(card).toContainText('Ready for review')
  const worker = { provider: 'codex', model: 'gpt-example', reasoningEffort: 'high' }
  const reviewer = { provider: 'claude', model: 'sonnet', reasoningEffort: 'medium' }
  expect(opendawn.log.slice(1).map((r) => r.config)).toEqual([worker, worker, reviewer])
  expect((await opendawn.api()).settings.model).toEqual({ provider: 'ollama', model: 'qwen3.5:4b' })
})
