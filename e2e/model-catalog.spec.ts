import { test, expect, button, settings, closeDialog, sendMessage } from './fixture.ts'
import type { Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import type { ProviderStatus } from '../shared/providers.ts'
import { join } from 'node:path'

const lists: ProviderStatus[] = [
  {
    id: 'ollama',
    local: true,
    available: true,
    name: 'Ollama',
    models: ['qwen3.5:4b'],
    defaultModel: 'qwen3.5:4b',
    catalogSource: 'endpoint',
    supportsImages: true,
    detail: 'Runs on this computer',
  },
  {
    id: 'openai',
    local: true,
    available: true,
    name: 'Local API',
    models: ['studio/chat', 'studio/vision'],
    defaultModel: 'studio/chat',
    catalogSource: 'endpoint',
    modelInfo: [{ id: 'studio/chat', name: 'studio/chat', supportsImages: false, contextWindow: 32000 }],
    supportsImages: true,
    detail: 'Runs on this computer',
  },
  {
    id: 'codex',
    local: false,
    name: 'Codex',
    available: true,
    models: ['gpt-example', 'gpt-light'],
    defaultModel: 'gpt-example',
    supportsImages: true,
    detail: 'Signed in · Sends requests to OpenAI',
    catalogSource: 'cli',
    modelInfo: [
      {
        id: 'gpt-example',
        name: 'GPT Example',
        efforts: ['low', 'medium', 'high', 'xhigh', 'persistent'],
        defaultEffort: 'medium',
        isDefault: true,
      },
      { id: 'gpt-light', name: 'GPT Light', efforts: ['low', 'medium'] },
    ],
  },
  {
    id: 'claude',
    local: false,
    name: 'Claude Code',
    available: true,
    models: ['default', 'opus', 'claude-sample-1[1m]', 'haiku'],
    defaultModel: 'default',
    supportsImages: true,
    detail: 'Signed in · Sends requests to Anthropic',
    catalogSource: 'cli',
    modelInfo: [
      {
        id: 'default',
        name: 'Default · Opus 5',
        resolvedModel: 'claude-opus-5',
        efforts: ['low', 'high', 'max'],
        isDefault: true,
      },
      { id: 'opus', name: 'Opus 5', efforts: ['low', 'high', 'max'] },
      { id: 'claude-sample-1[1m]', name: 'Sample 1', efforts: ['low', 'medium', 'high'] },
      { id: 'haiku', name: 'Haiku 5' },
    ],
  },
]
test('parallel local work is opt-in and can be disabled after reopening Settings', async ({ page, opendawn }) => {
  await page.route('**/api/models', (r) => r.fulfill({ json: lists }))
  await settings(page, 'Models')
  const toggle = page.getByRole('switch', { name: 'Run two local tasks at once' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await closeDialog(page)
  await page.reload()
  await expect(page.locator('.workspace')).toBeVisible()
  await settings(page, 'Models')
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  expect((await opendawn.api()).settings.parallelLocal).toBe(false)
})

function controls(page: Page) {
  const provider = (name: string) => page.locator('.model-choice').filter({ hasText: name })
  const model = page.getByRole('combobox', { name: 'Model', exact: true })
  const effort = page.getByRole('combobox', { name: 'Reasoning effort', exact: true })
  return { provider, model, effort }
}

async function check(page: Page, name: string) {
  const field = page.locator('.model-config')
  await expect(field).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await expect.poll(() => field.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  if (process.env.OPENDAWN_MODEL_SHOTS)
    await page.screenshot({ path: join(process.env.OPENDAWN_MODEL_SHOTS, 'models-' + name + '.png') })
  if (process.env.OPENDAWN_MODEL_AXE) {
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(results.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  }
}

test('model and effort dropdowns follow provider capabilities and persist the runnable ID', async ({
  page,
  opendawn,
}) => {
  await page.route('**/api/models', (r) => r.fulfill({ json: lists }))
  await settings(page, 'Models')
  const { provider, model, effort } = controls(page)
  await expect(model).toHaveValue('qwen3.5:4b')
  await expect(effort).toHaveCount(0)
  await provider('Local API').click()
  await expect(model).toHaveValue('studio/chat')
  await expect(page.locator('#model-detail')).toContainText('32K context')
  await model.selectOption('studio/vision')
  await provider('Codex').click()
  await expect(model).toHaveValue('gpt-example')
  await expect(effort.locator('option')).toHaveText([
    'Default · Medium',
    'Low',
    'Medium',
    'High',
    'Extra high',
    'Persistent',
  ])
  await effort.selectOption('persistent')
  await check(page, 'example')
  await model.selectOption('gpt-light')
  await expect(effort).toHaveValue('')
  await expect(effort.locator('option')).toHaveText(['CLI default', 'Low', 'Medium'])
  await page.locator('.online-consent input').check()
  await provider('Claude Code').click()
  await expect(page.locator('.online-consent input')).not.toBeChecked()
  await expect(model.locator('option')).toHaveText([
    'Default · Opus 5',
    'Opus 5',
    'Sample 1 · 1M context',
    'Haiku 5',
  ])
  await model.selectOption('haiku')
  await expect(effort).toHaveCount(0)
  await model.selectOption('claude-sample-1[1m]')
  await effort.selectOption('high')
  await expect(button(page, 'Use model')).toBeDisabled()
  await page.locator('.online-consent input').check()
  await button(page, 'Use model').click()
  const config = { provider: 'claude', model: 'claude-sample-1[1m]', reasoningEffort: 'high' }
  await expect.poll(async () => (await opendawn.api()).settings.model).toEqual(config)
  await page.reload()
  await expect(page.locator('.workspace')).toBeVisible()
  await settings(page, 'Models')
  await expect(model).toHaveValue(config.model)
  await expect(effort).toHaveValue('high')
  expect(opendawn.log).toEqual([])
  await closeDialog(page)
  await sendMessage(page, 'What is the largest planet?')
  await expect.poll(() => opendawn.log[0]?.config).toEqual(config)
  await settings(page, 'Models')
  await effort.selectOption('')
  await button(page, 'Use model').click()
  await expect
    .poll(async () => (await opendawn.api()).settings.model)
    .toEqual({ provider: 'claude', model: config.model })
})

test('refresh keeps the saved model, handles missing IDs and clearly labels limited catalogs', async ({
  page,
  opendawn,
}) => {
  let shown = lists
  await page.route('**/api/models', (r) => r.fulfill({ json: shown }))
  await settings(page, 'Models')
  const { provider, model, effort } = controls(page)
  await provider('Codex').click()
  await model.selectOption('gpt-example')
  await effort.selectOption('persistent')
  await page.locator('.online-consent input').check()
  await button(page, 'Use model').click()
  await expect.poll(async () => (await opendawn.api()).settings.model.reasoningEffort).toBe('persistent')
  const refresh = async (patch: Partial<ProviderStatus>) => {
    shown = lists.map((s) => (s.id === 'codex' ? { ...s, ...patch } : s))
    await button(page, 'Refresh providers').click()
    await expect(button(page, 'Refresh providers')).toBeEnabled()
  }
  await refresh({ models: ['gpt-light'], defaultModel: 'gpt-light', modelInfo: lists[2].modelInfo?.slice(1) })
  await expect(provider('Codex')).toContainText('Model missing')
  await expect(model).toHaveValue('gpt-example')
  await expect(model.locator('option:checked')).toHaveText(/unavailable/)
  await button(page, 'Choose gpt-light').click()
  await expect(model).toHaveValue('gpt-light')
  await expect(effort).toHaveValue('')
  await refresh({ catalogSource: 'bundled' })
  await expect(page.locator('#model-detail')).toContainText('installed CLI')
  await refresh({ models: ['default'], defaultModel: 'default', modelInfo: [], catalogSource: 'fallback' })
  await expect(page.locator('#model-detail')).toContainText('Couldn’t read')
  await expect(button(page, 'Use model')).toBeDisabled()
  expect((await opendawn.api()).settings.model).toEqual({
    provider: 'codex',
    model: 'gpt-example',
    reasoningEffort: 'persistent',
  })
  expect(opendawn.log).toEqual([])
})

test('installed CLI catalogs appear in Settings without generating a turn', async ({ page, opendawn }) => {
  test.skip(
    process.env.OPENDAWN_TEST_MODEL_CATALOG !== '1',
    'Needs signed-in Claude and Codex CLIs on this computer',
  )
  await page.route('**/api/models', (r) => r.continue())
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 1440, height: 810 })
  await settings(page, 'Models')
  const { provider, model, effort } = controls(page)
  for (const name of ['Claude Code', 'Codex']) {
    await expect(provider(name)).toContainText('Signed in', { timeout: 12000 })
    await provider(name).click()
    await expect(effort).toBeVisible()
    expect(await model.locator('option').count()).toBeGreaterThan(1)
    await expect(page.locator('#model-detail')).not.toContainText('installed CLI')
    await check(page, name === 'Codex' ? 'codex' : 'claude')
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await model.scrollIntoViewIfNeeded()
  await check(page, 'phone')
  expect(opendawn.log).toEqual([])
  expect((await opendawn.api()).settings.model.provider).toBe('ollama')
})

test('connection tests need explicit online consent, use a fixed prompt and leave chat and settings alone', async ({
  page,
  opendawn,
}) => {
  await page.route('**/api/models', (r) => r.fulfill({ json: lists }))
  const selected = { provider: 'codex', model: 'gpt-example', reasoningEffort: 'low' }
  const previous = await opendawn.api()
  await expect(opendawn.api('models/test', 'POST', { model: selected })).rejects.toThrow(/Confirm the online test/)
  await expect(
    opendawn.api('models/test', 'POST', {
      model: selected,
      confirmOnline: true,
      content: 'Not a connection test',
    }),
  ).rejects.toThrow(/400/)
  await settings(page, 'Models')
  const { provider, effort } = controls(page)
  await provider('Codex').click()
  await effort.selectOption('low')
  await button(page, 'Test model').click()
  await expect(page.locator('#model-detail')).toContainText('No workspace data')
  await button(page, 'Cancel test').click()
  expect(opendawn.log).toEqual([])
  await button(page, 'Test model').click()
  await button(page, 'Run test').click()
  await expect(page.locator('#model-detail')).toContainText('Model replied in')
  await expect(button(page, 'Use model')).toBeDisabled()
  expect(opendawn.log).toHaveLength(1)
  expect(opendawn.log[0].config).toEqual(selected)
  expect(opendawn.log[0].messages).toEqual([{ role: 'user', content: 'Reply OK.' }])
  await provider('Ollama').click()
  await button(page, 'Test model').click()
  await expect(page.locator('#model-detail')).toContainText('Model replied in')
  expect(opendawn.log).toHaveLength(2)
  const after = await opendawn.api()
  expect(after.settings).toEqual(previous.settings)
  expect(after.messages).toEqual(previous.messages)
  expect(after.tasks).toEqual(previous.tasks)
})

test('connection test errors stay with the selection and switching cancels a pending check', async ({
  page,
  opendawn,
}) => {
  await page.route('**/api/models', (r) => r.fulfill({ json: lists }))
  const { ModelError } = await import('../server/providers/wire.ts')
  let calls = 0
  let aborted = false
  opendawn.instance.worker.stream = async function* (r) {
    if (++calls === 1) throw new ModelError('Synthetic provider is temporarily unavailable (HTTP 503).')
    await new Promise<void>((resolve) =>
      r.signal!.addEventListener(
        'abort',
        () => {
          aborted = true
          resolve()
        },
        { once: true },
      ),
    )
    yield 'ignored'
  }
  await settings(page, 'Models')
  await button(page, 'Test model').click()
  await expect(page.locator('#model-detail')).toContainText('HTTP 503')
  await button(page, 'Test again').click()
  await expect(button(page, 'Stop test')).toBeVisible()
  await expect.poll(() => calls).toBe(2)
  await controls(page).provider('Local API').click()
  await expect.poll(() => aborted).toBe(true)
  await expect(page.locator('#model-detail')).toContainText('32K context')
  await expect.poll(() => opendawn.instance.worker.active.size).toBe(0)
})

test('local thinking controls accept levels and true or false without changing providers', async ({
  page,
  opendawn,
}) => {
  const info = [
    {
      id: 'qwen3.5:4b',
      name: 'qwen3.5:4b',
      thinkingOptions: [false, true],
      contextWindow: 262144,
      requestedContext: 32768,
    },
    { id: 'large:10b', name: 'large:10b', thinkingOptions: ['low', 'medium', 'high'] },
  ]
  await page.route('**/api/models', (r) =>
    r.fulfill({ json: [{ ...lists[0], models: info.map((m) => m.id), modelInfo: info }] }),
  )
  await settings(page, 'Models')
  const thinking = page.getByRole('combobox', { name: 'Thinking', exact: true })
  await expect(thinking.locator('option')).toHaveText(['Automatic', 'Off', 'On'])
  await expect(page.locator('#model-detail')).toContainText('32,768 tokens requested (262,144 max)')
  await thinking.selectOption({ label: 'Off' })
  await button(page, 'Use model').click()
  await expect.poll(async () => (await opendawn.api()).settings.model.ollamaThinking).toBe(false)
  await controls(page).model.selectOption('large:10b')
  await expect(thinking.locator('option')).toHaveText(['Automatic', 'Low', 'Medium', 'High'])
  await expect(thinking).toHaveValue('')
  await thinking.selectOption({ label: 'High' })
  await button(page, 'Use model').click()
  await expect.poll(async () => (await opendawn.api()).settings.model.ollamaThinking).toBe('high')
  expect(opendawn.log).toHaveLength(0)
})
