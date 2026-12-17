import { test, expect, button, field, item, sendMessage, settings, closeDialog } from './fixture.ts'
import type { Page } from '@playwright/test'

async function noClipping(page: Page, selectors: string[]) {
  await expect
    .poll(() =>
      page.evaluate(
        (names) =>
          names.flatMap((name) => {
            const node = document.querySelector<HTMLElement>(name)
            if (!node) return [name + ' is missing']
            const rect = node.getBoundingClientRect()
            if (node.scrollWidth > node.clientWidth + 2 || rect.right > innerWidth + 1 || rect.x < -1)
              return [name + ' is clipped']
            return []
          }),
        selectors,
      ),
    )
    .toEqual([])
}

test.describe('touch navigation', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 393, height: 852 } })
  test('welcome, drawer, new channel and profile settings use the narrow layout', async ({ page, opendawn }) => {
    const bubble = page.locator('.bubble.intro')
    await expect(bubble).toBeInViewport({ ratio: 1 })
    await expect(page.locator('.suggestion-card')).toBeInViewport({ ratio: 1 })
    await button(bubble, 'Show more').click()
    await expect(bubble).toContainText('our first day')
    await button(bubble, 'Show less').click()
    await button(page, 'Open sidebar').click()
    await button(page, 'New channel').click()
    await field(page, 'Name').fill('Walking group')
    await button(page, 'Create').click()
    await expect(page.locator('.chat-header .head-title')).toHaveText('Walking group')
    const box = page.locator('.composer textarea')
    await box.fill('One')
    await box.press('Enter')
    await box.pressSequentially('Two')
    await expect(box).toHaveValue('One\nTwo')
    await button(page, 'Send message').click()
    await expect(page.locator('.chat')).toContainText('All done.')
    expect(opendawn.log[0].messages.at(-1)?.content).toMatch(/One\nTwo/)
    await button(page, 'Account and settings').click()
    await page.getByRole('menuitem').filter({ hasText: 'Settings' }).click()
    await button(page.locator('.pref-nav'), 'General').click()
    await button(page.locator('.pref-page'), 'Settings').click()
    await button(page.locator('.pref-nav'), 'Notifications').click()
    await noClipping(page, ['.settings-dialog', '.pref-page'])
    await closeDialog(page)
    await expect(page.locator('.mobile-nav')).toBeInViewport({ ratio: 1 })
  })
  test('tasks, scheduling and editable Make templates fit a 320 pixel phone at system dark', async ({
    page,
    opendawn,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('.bubble.intro')).toBeInViewport({ ratio: 1 })
    await expect(page.locator('.chat .bubble').first()).toHaveCSS('color', 'rgb(240, 240, 240)')
    await button(page.locator('.mobile-nav'), 'Tasks').click()
    await noClipping(page, ['.tasks-panel', '.tasks-tools', '.task-entry', '.task-core', '.mobile-nav'])
    expect(
      await page
        .locator('.task-core')
        .first()
        .evaluate(
          (el) => el.children[0].getBoundingClientRect().right <= el.children[1].getBoundingClientRect().left,
        ),
    ).toBeTruthy()
    await button(page, 'Scheduled').click()
    await button(page, 'Schedule a task').click()
    await button(page, 'Remind me').click()
    await field(page, 'Remind me to').fill('Check the budget')
    await page.getByRole('combobox', { name: 'Repeat' }).selectOption('monthly')
    await page.getByRole('combobox', { name: 'Day of month' }).selectOption('last')
    await button(page, 'Schedule').click()
    await expect(page.locator('.routine-entry').filter({ hasText: 'Check the budget' })).toContainText('Last day')
    expect((await opendawn.api()).routines.at(-1)?.schedule).toMatchObject({ type: 'monthly', day: 'last' })
    await button(page.locator('.mobile-nav'), 'Make').click()
    await noClipping(page, ['.make-view', '.make-hero', '.make-entry', '.make-controls', '.make-gallery'])
    await page.locator('.tile-open').filter({ hasText: 'Project brief' }).click()
    await expect(page.locator('.file-panel')).toContainText('Who it’s for')
    await noClipping(page, ['.file-panel', '.file-panel header'])
    await button(page, 'Edit').click()
    await expect(page.locator('.tiptap')).toBeEditable()
    await button(page, 'Cancel').click()
    await button(page, 'Back to Make').click()
    await button(page.locator('.mobile-nav'), 'Chat').click()
    await expect(page.locator('.bubble.intro')).toBeInViewport()
  })
  test('long names and several files leave the keyboard, remove and send controls usable', async ({
    page,
    opendawn,
  }) => {
    const text = 'sample upload only'
    const names = ['minutes from last month '.repeat(4) + '.md', 'subject.txt', 'sales.csv']
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles(names.map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })))
    await expect(page.locator('.composer .file-block')).toHaveCount(3)
    await noClipping(page, ['.composer', '.composer-area', '.chat'])
    await button(page, 'Remove sales.csv').click()
    await expect(page.locator('.composer .file-block')).toHaveCount(2)
    await button(page, 'Send message').click()
    await expect(page.locator('.message .file-block')).toHaveCount(2)
    await expect(page.locator('.chat')).toContainText('All done.')
    expect(opendawn.log[0].messages.at(-1)?.content).toContain('sample upload only')
    expect(opendawn.log[0].messages.at(-1)?.content).not.toContain('sales.csv')
    await noClipping(page, ['.composer', '.transcript-body', '.chat'])
  })
})
test('keyboard shortcuts, archive restoration, voice consent and switching linked tasks', async ({
  page,
  opendawn,
}) => {
  await button(page, 'New channel').click()
  await field(page, 'Name').fill('Studio review')
  await button(page, 'Create').click()
  await button(page.locator('.sidebar'), 'Studio review').hover()
  await button(page, 'Options for Studio review').click()
  await item(page, 'Archive').click()
  await expect(button(page, 'Studio review')).toHaveCount(0)
  await button(page, 'Filter channels').click()
  await item(page, 'Archived').click()
  await button(page, 'Restore Studio review').click()
  await button(page, 'Archived').click()
  await expect(button(page, 'Studio review')).toBeVisible()
  await page.keyboard.press('Control+Shift+b')
  await expect(button(page, 'Open sidebar')).toBeVisible()
  await page.keyboard.press('Control+Shift+b')
  await expect(button(page, 'Close sidebar')).toBeVisible()
  await page.keyboard.press('Control+/')
  await expect(page.getByRole('dialog')).toContainText('Keyboard shortcuts')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const { voiceReady } = await opendawn.api()
  const checkVoiceDialog = async () => {
    const dialog = page.getByRole('dialog', { name: 'Voice chat' })
    await expect(dialog).toBeVisible()
    if (voiceReady) await expect(button(dialog, 'Start voice chat')).toBeVisible()
    else {
      await expect(dialog).toContainText('node scripts/voice-setup.mjs')
      await expect(button(dialog, 'Start voice chat')).toHaveCount(0)
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('opendawn-open-voice')))
  await checkVoiceDialog()
  await page.keyboard.press('Control+Meta+t')
  await checkVoiceDialog()
  expect(opendawn.log).toEqual([])
  await sendMessage(page, 'Create a document for a launch and draft an email about it to lee@example.org.')
  const list = page.getByRole('group', { name: 'Related tasks' })
  await expect(list).toContainText('Ready for review')
  await expect(list).toContainText('Needs input')
  await list.getByRole('button').first().click()
  await expect(page.locator('.task-detail .file-tile')).toContainText('Revised brief')
  await button(page, 'Switch related task').click()
  await page.getByRole('menuitem').filter({ hasText: 'draft an email' }).click()
  await expect(page.locator('.task-detail .mail-summary')).toContainText('lee@example.org')
  await button(page.locator('.task-detail'), 'Later').click()
  await expect.poll(async () => (await opendawn.api()).approvals.at(-1)?.state).toBe('later')
})

test('opt-in Mac alerts pass only the message ID and review flag, once per completed reply', async ({
  page,
  opendawn,
}) => {
  const signals: Record<string, unknown>[] = []
  await page.exposeFunction('opendawnNoticeFixture', (data: Record<string, unknown>) => {
    signals.push(data)
  })
  await page.addInitScript(() => {
    const w = window as unknown as { webkit: object; opendawnNoticeFixture: (d: object) => Promise<void> }
    let enabled = false
    w.webkit = {
      messageHandlers: {
        opendawnNotifications: {
          postMessage: async (data: { action: string }) => {
            await w.opendawnNoticeFixture(data)
            if (data.action === 'request') enabled = true
            if (data.action === 'disable') enabled = false
            return { enabled, permission: enabled ? 'granted' : 'default' }
          },
        },
      },
    }
  })
  await page.reload()
  await expect(page.locator('.workspace')).toBeVisible()
  await sendMessage(page, 'Hello before opting in')
  await expect(page.locator('.chat')).toContainText('All done.')
  const sent = () => signals.filter((o) => o.action === 'complete')
  expect(sent()).toEqual([])
  await settings(page, 'Notifications')
  await page.getByRole('switch', { name: 'Get notified' }).click()
  await expect.poll(async () => (await opendawn.api()).settings.notifications).toBe(true)
  await closeDialog(page)
  await sendMessage(page, 'Draft an email to lee@example.org about tomorrow’s lunch')
  await expect(page.locator('.approval-card')).toBeVisible()
  await expect.poll(sent).toHaveLength(1)
  const message = (await opendawn.api()).messages.find((m) => m.approval)!
  expect(sent()[0]).toEqual({ action: 'complete', id: message.id, needsReview: true })
  await opendawn.api('messages/' + message.id, 'PATCH', { saved: true })
  await settings(page, 'Notifications')
  await page.getByRole('switch', { name: 'Get notified' }).click()
  await expect.poll(async () => (await opendawn.api()).settings.notifications).toBe(false)
  expect(sent()).toHaveLength(1)
})

test('dismissing browser notification permission or denying it leaves the opt-in off', async ({
  page,
  opendawn,
}) => {
  await page.addInitScript(() => {
    let count = 0
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      value: {
        permission: 'default',
        async requestPermission() {
          return (this.permission = ++count > 1 ? 'denied' : 'default')
        },
      },
    })
  })
  await page.reload()
  await expect(page.locator('.workspace')).toBeVisible()
  await settings(page, 'Notifications')
  const toggle = page.getByRole('switch', { name: 'Get notified' })
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(page.locator('.blocked').filter({ hasText: 'Allow notifications' })).toBeVisible()
  await expect(toggle).not.toBeChecked()
  expect((await opendawn.api()).settings.notifications).toBe(false)
})

test('a background refresh while creating a channel cannot send navigation back to Everything', async ({
  page,
  opendawn,
}) => {
  // Schedule two reads in a known order. The one initiated by the mutation
  // returns while the newer focus refresh is held by the transport.
  await page.addInitScript(() =>
    Object.defineProperty(window, 'EventSource', {
      value: class extends EventTarget {
        close() {}
      },
    }),
  )
  await page.goto(opendawn.host)
  await button(page, 'New channel').click()
  await field(page, 'Name').fill('Walking group')
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  let count = 0
  await page.route('**/api/state', async (route) => {
    const n = ++count
    const response = await route.fetch()
    if (n === 1) {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await started.promise
    } else if (n === 2) {
      started.resolve()
      await finish.promise
    }
    await route.fulfill({ response })
  })
  try {
    await button(page, 'Create').click()
    await expect.poll(() => count).toBeGreaterThanOrEqual(2)
    await expect(page.locator('.chat-header .head-title')).toHaveText('Walking group')
  } finally {
    finish.resolve()
    await page.unrouteAll({ behavior: 'wait' })
  }
  await expect(page.locator('.chat-header .head-title')).toHaveText('Walking group')
})
