import { test, expect, button, field, sendMessage } from './fixture.ts'

for (const width of [1280, 375]) {
  test(
    'chat accepts just the missing hours and retains the schedule through edits at ' + width,
    async ({ page, opendawn }) => {
      await page.setViewportSize({ width, height: 840 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const chat = page.locator('.chat')
      await sendMessage(page, 'Please check my inbox every 15 minutes on weekdays from 8 to 10')
      await expect(chat).toContainText('Which hours did you mean?')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect((await opendawn.api()).routines).toHaveLength(2)
      await sendMessage(page, '8am to 10pm')
      await expect(chat).toContainText('Every 15 minutes · Weekdays · 8:00 AM–10:00 PM')
      await expect(chat.locator('.routine-status')).toContainText('Next run')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      const saved = (await opendawn.api()).routines.at(-1)!
      expect(saved.schedule).toEqual({
        type: 'interval',
        minutes: 15,
        days: [1, 2, 3, 4, 5],
        window: { start: '08:00', end: '22:00' },
      })
      await button(page.locator(width < 760 ? '.mobile-nav' : '.sidebar'), 'Tasks').click()
      await button(page, 'Scheduled').click()
      const row = page.locator('.routine-entry').filter({ hasText: 'Check my inbox' })
      await row.locator('.task-body').click()
      const editor = page.getByRole('dialog')
      await expect(editor.getByRole('switch', { name: 'Limit hours' })).toHaveAttribute('aria-checked', 'true')
      await expect(editor.getByLabel('Start', { exact: true })).toHaveValue('08:00')
      await expect(editor.getByLabel('Stop before', { exact: true })).toHaveValue('22:00')
      await expect(button(editor, 'Friday')).toHaveAttribute('aria-pressed', 'true')
      await expect(button(editor, 'Sunday')).toHaveAttribute('aria-pressed', 'false')
      expect(
        await editor.locator('.modal-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBeTruthy()
      await field(editor, 'Name').fill('Check my inbox for decisions')
      await button(editor, 'Save').click()
      await expect(editor).toHaveCount(0)
      expect((await opendawn.api()).routines.at(-1)?.schedule).toEqual(saved.schedule)
      await row.locator('.task-body').click()
      await button(editor, 'Friday').click()
      await editor.getByLabel('Stop before', { exact: true }).fill('08:00')
      await button(editor, 'Save').click()
      await expect(editor.getByRole('alert')).toContainText('different start and end')
      await editor.getByLabel('Stop before', { exact: true }).fill('17:00')
      await button(editor, 'Save').click()
      await expect(editor).toHaveCount(0)
      await expect(row).toContainText('Mon, Tue, Wed, Thu · 8:00 AM–5:00 PM')
      const routines = (await opendawn.api()).routines
      expect(routines).toHaveLength(3)
      expect(routines.find((r) => r.id === saved.id)?.schedule).toEqual({
        type: 'interval',
        minutes: 15,
        days: [1, 2, 3, 4],
        window: { start: '08:00', end: '17:00' },
      })
      expect(opendawn.log).toHaveLength(0)
    },
  )
}
