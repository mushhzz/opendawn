import type { Locator, Page } from '@playwright/test'
import { mainId } from '../shared/app.ts'
import { button, expect, field, test } from './fixture.ts'

async function tabTo(page: Page, target: Locator, limit = 24) {
  // WebKit's default Mac preference skips buttons unless Option is held.
  const key = page.context().browser()?.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab'
  await expect(target).toBeVisible()
  for (let i = 0; i < limit; i++) {
    if (await target.evaluate((node) => node === document.activeElement)) return
    await page.keyboard.press(key)
  }
  await expect(target).toBeFocused()
}

test('Mac dialogs and menus restore the draft caret without an invisible close button', async ({ page, opendawn }) => {
  const draft = field(page, 'Message OpenDawn')
  await draft.fill('left right')
  await draft.press('ArrowLeft')
  await page.keyboard.press('Meta+k')
  const query = field(page, 'Search everything')
  await expect(query).toBeFocused()
  await expect(button(page, 'Close dialog')).toHaveCount(0)
  await query.fill('morning brief')
  await page.keyboard.press('Escape')
  await expect(draft).toBeFocused()
  await page.keyboard.insertText('!')
  await expect(draft).toHaveValue('left righ!t')
  for (const [key, name] of [
    ['Meta+,', 'Settings'],
    ['Meta+/', 'Keyboard shortcuts'],
    ['Control+Meta+t', 'Voice chat'],
  ]) {
    await page.keyboard.press(key)
    await expect(page.getByRole('dialog', { name, exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(draft).toBeFocused()
  }
  await page.keyboard.press('Meta+Shift+b')
  await expect(button(page, 'Open sidebar')).toBeVisible()
  await page.keyboard.press('Meta+Shift+b')
  await expect(button(page, 'Close sidebar')).toBeVisible()
  await expect(draft).toBeFocused()
  const picker = page.waitForEvent('filechooser')
  await page.keyboard.press('Meta+u')
  await (await picker).setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Test note') })
  await expect(button(page, 'Remove notes.txt')).toBeVisible()
  await expect(draft).toHaveValue('left righ!t')
  const add = button(page, 'Add to chat')
  await add.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(add).toBeFocused()
  expect(opendawn.log).toEqual([])
})

test('completing an attachment leaves keyboard focus in a newly opened menu', async ({ page, opendawn }) => {
  const upload = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  await page.route('**/api/attachments?*', async (route) => {
    started.resolve()
    await upload.promise
    await route.fallback()
  })
  const draft = field(page, 'Message OpenDawn')
  await draft.fill('Keep the caret')
  const picker = page.waitForEvent('filechooser')
  await page.keyboard.press('Meta+u')
  await (await picker).setFiles({ name: 'slow.txt', mimeType: 'text/plain', buffer: Buffer.from('Slow note') })
  await started.promise
  const add = button(page, 'Add to chat')
  await add.focus()
  await page.keyboard.press('Enter')
  const first = page.getByRole('menuitem').first()
  await expect(first).toBeFocused()
  upload.resolve()
  await expect(button(page, 'Remove slow.txt')).toBeVisible()
  await expect(first).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(add).toBeFocused()
  await expect(draft).toHaveValue('Keep the caret')
  expect(opendawn.log).toEqual([])
})

test('a long chat has a keyboard shortcut to the draft and focused message search results', async ({
  page,
  opendawn,
}) => {
  const store = opendawn.instance.store
  const now = Date.now()
  store.atomic(() => {
    for (let n = 1; n <= 180; n++) {
      store.addMessage({
        channel: mainId,
        role: 'user',
        text: 'Keyboard note ' + String(n).padStart(3, '0'),
        createdAt: now + n,
      })
    }
  })
  await page.reload()
  const skip = button(page, 'Skip to message box')
  await tabTo(page, skip, 1)
  await expect(skip).toHaveCSS('clip-path', 'none')
  await page.keyboard.press('Meta+/')
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(skip).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(field(page, 'Message OpenDawn')).toBeFocused()
  await page.keyboard.press('Meta+k')
  await field(page, 'Search everything').fill('Keyboard note 084')
  await page.keyboard.press('Enter')
  const hit = page.locator('[data-message]').filter({ hasText: 'Keyboard note 084' })
  await expect(hit).toBeInViewport()
  await expect(hit).toBeFocused()
  await page.keyboard.press('Meta+,')
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(hit).toBeFocused()
  await tabTo(page, button(hit, 'Reply'), 2)
  expect(opendawn.log).toEqual([])
})

test('keyboard navigation enters Tasks, Make and file history without traversing the chat', async ({
  page,
  opendawn,
}) => {
  await tabTo(page, button(page.locator('.sidebar'), 'Tasks'))
  await page.keyboard.press('Enter')
  const details = page.locator('.panel-wrap')
  await expect(page.locator('.tasks-panel')).toBeVisible()
  await expect(details).toBeFocused()
  await tabTo(page, button(details, 'Scheduled'), 6)
  await page.keyboard.press('Enter')
  await expect(button(details, 'Schedule a task')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(details).toHaveCount(0)
  await expect(button(page.locator('.sidebar'), 'Tasks')).toBeFocused()
  await tabTo(page, button(page.locator('.sidebar'), 'Make'), 2)
  await page.keyboard.press('Enter')
  await expect(page.locator('.make-view')).toBeVisible()
  await expect(page.locator('.stage')).toBeFocused()
  await tabTo(page, page.locator('.tile-open').filter({ hasText: 'Project brief' }))
  await page.keyboard.press('Enter')
  await expect(page.locator('.file-panel')).toBeVisible()
  await expect(details).toBeFocused()
  await tabTo(page, button(details, 'Version history'), 5)
  await page.keyboard.press('Enter')
  const history = page.getByRole('region', { name: 'Version history' })
  await expect(history).toContainText('Version 1')
  await expect(history.getByRole('button', { pressed: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(history).toHaveCount(0)
  await expect(button(details, 'Version history')).toBeFocused()
  await tabTo(page, button(details, 'Download file'), 3)
  await page.keyboard.press('Escape')
  await expect(page.locator('.make-view')).toBeVisible()
  await expect(page.locator('.stage')).toBeFocused()
  expect(opendawn.log).toEqual([])
})

test('a chain of connected-source dialogs returns to its first trigger', async ({ page, opendawn }) => {
  const plugins = button(page, 'Plugins')
  await tabTo(page, plugins)
  await page.keyboard.press('Enter')
  await expect(button(page, 'Close plugins')).toBeFocused()
  await tabTo(page, page.getByRole('button', { name: /1 connected.*My plugins/ }), 2)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'Local inbox' })).toBeVisible()
  await tabTo(page, button(page, 'Browse sources'))
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Sources', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(plugins).toBeFocused()
  expect(opendawn.log).toEqual([])
})

test.describe('temporary navigation', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 320, height: 568 } })
  test('touch navigation leaves the phone keyboard alone after drawer and search actions', async ({
    page,
    opendawn,
  }) => {
    const composer = field(page, 'Message')
    await expect(composer).not.toBeFocused()
    await composer.tap()
    await expect(composer).toBeFocused()
    await composer.evaluate((node) =>
      node.addEventListener('focus', () => node.setAttribute('data-refocused', 'yes')),
    )
    await button(page, 'Open sidebar').tap()
    await button(page, 'Close sidebar').tap()
    await expect(composer).not.toBeFocused()
    await page.keyboard.press('Meta+k')
    await field(page, 'Search everything').fill('welcome!')
    await page.getByRole('option').first().tap()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(composer).not.toBeFocused()
    await expect(composer).not.toHaveAttribute('data-refocused', 'yes')
    expect(opendawn.log).toEqual([])
  })
  test('narrow file drawers retain an unsent comment across Escape and history', async ({ page, opendawn }) => {
    await button(page, 'Make').click()
    await page.locator('.tile-open').filter({ hasText: 'Project brief' }).click()
    const panel = page.locator('.file-panel')
    const comments = button(panel, 'Comments')
    const note = field(panel, 'Add a comment')
    await comments.click()
    await expect(note).toBeFocused()
    await expect(panel.locator('.preview-panel')).toHaveAttribute('inert', '')
    await page.keyboard.insertText('Flag the delivery date')
    await page.keyboard.press('Escape')
    await expect(comments).toBeFocused()
    await expect(note).toHaveCount(0)
    await expect(panel.locator('.preview-panel')).not.toHaveAttribute('inert', '')
    const history = button(panel, 'Version history')
    await history.click()
    await expect(panel.locator('.revision.active')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(history).toBeFocused()
    await tabTo(page, comments, 2)
    await page.keyboard.press('Enter')
    await expect(note).toHaveValue('Flag the delivery date')
    await page.keyboard.press('Meta+Enter')
    await expect(panel.locator('.comment')).toHaveCount(1)
    await expect(note).toHaveValue('')
    expect(opendawn.log).toEqual([])
  })
  test('Tab stays inside the drawer and Escape dismisses one layer at a time', async ({ page, opendawn }) => {
    const opener = button(page, 'Open sidebar')
    await tabTo(page, opener, 2)
    await page.keyboard.press('Enter')
    const drawer = page.getByRole('dialog', { name: 'Navigation' })
    const close = button(drawer, 'Close sidebar')
    await expect(close).toBeFocused()
    await expect(page.locator('.stage')).toHaveAttribute('inert', '')
    let pickers = 0
    page.on('filechooser', () => {
      pickers++
    })
    await page.keyboard.press('Meta+u')
    await page.keyboard.press('Shift+Tab')
    await expect(button(drawer, 'What’s new')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(close).toBeFocused()
    const filter = button(drawer, 'Search channels')
    await tabTo(page, filter, 8)
    await page.keyboard.press('Enter')
    await expect(field(drawer, 'Search channels')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(filter).toBeFocused()
    await page.keyboard.press('Meta+,')
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(filter).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(opener).toBeFocused()
    const draft = field(page, 'Message')
    await draft.focus()
    await page.keyboard.press('Meta+Shift+b')
    await expect(close).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(draft).toBeFocused()
    expect(pickers).toBe(0)
    expect(opendawn.log).toEqual([])
  })
})
