import { test, expect, button } from './fixture.ts'
import type { SourceItem } from '../shared/connectors.ts'
import { join } from 'node:path'

for (const width of [1280, 375])
  test(
    'a grouped suggestion opens both sources and starts one reviewed draft at ' + width,
    async ({ page, opendawn }) => {
      await page.setViewportSize({ width, height: 840 })
      await page.emulateMedia({ reducedMotion: 'reduce' })
      if (width < 760)
        await expect
          .poll(() => page.locator('.sidebar').evaluate((el) => el.getBoundingClientRect().right))
          .toBeLessThanOrEqual(1)
      const { store: s, worker: w } = opendawn.instance
      const first: SourceItem = {
        id: 'one',
        threadId: 'one',
        kind: 'mail',
        connectorId: 'account',
        source: 'Test',
        date: new Date().toISOString(),
        title: 'Cedar print run',
        snippet: 'Our press is waiting for your choice of finish by noon.',
        from: 'Ana <ana@example.org>',
      }
      const second = {
        ...first,
        id: 'two',
        threadId: 'two',
        title: 'Cedar finish',
        snippet: 'The print team is waiting too.',
        from: 'Jo <jo@example.org>',
      }
      const rows = [first, second]
      w.kit.list = () => [
        {
          kind: 'google',
          google: { services: ['gmail'] },
          id: 'account',
          name: 'Test',
          createdAt: '2026-01-01',
          sources: ['mail'],
          actions: [],
        },
      ]
      w.kit.recent = async () => ({ items: rows, errors: [], truncated: false })
      w.kit.detail = async (id) => rows.find((r) => r.id === id)!
      const original = w.stream
      w.stream = async function* (r) {
        if (r.system.includes('Revise one unsent'))
          yield JSON.stringify({ body: 'Thanks for the update. I understand the press is available.' })
        else if (r.system.includes('Triage recent records'))
          yield JSON.stringify({
            actions: [
              {
                refs: [1, 2],
                kind: 'blocked',
                title: 'Choose the Cedar print finish',
                quote: first.snippet,
                due: 'by noon',
                priority: 'now',
              },
            ],
          })
        else yield* original(r)
      }
      w.runRoutine(s.need('routines', 'checkin'), false)
      w.kick()
      const entry = page.locator('.with-priorities')
      await expect(entry).toContainText('Related mail from Jo')
      await expect(entry).toContainText('Due')
      await expect(entry.locator('.brief-chip')).toHaveCount(1)
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect(entry).toBeInViewport()
      expect(
        await entry.evaluate(
          (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
        ),
      ).toBeTruthy()
      if (process.env.OPENDAWN_PROACTIVE_SHOTS)
        await page.screenshot({ path: join(process.env.OPENDAWN_PROACTIVE_SHOTS, 'check-' + width + '.png') })
      const option = page.getByRole('group', { name: 'Scheduled drafts' })
      const toggle = option.getByRole('switch', { name: 'Prepare drafts ahead of time' })
      await expect(toggle).not.toBeChecked()
      await expect(option).toContainText('Nothing is sent automatically')
      expect(await option.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBeTruthy()
      if (width < 760) {
        await button(option, 'Dismiss draft suggestion').click()
        await expect(option).toHaveCount(0)
        await page.reload()
        await expect(entry).toBeVisible()
        await expect(option).toHaveCount(0)
        expect(s.settings.prepare).toBe(false)
      } else {
        await toggle.click()
        await expect(option).toHaveCount(0)
        expect(s.settings.prepare).toBe(true)
        expect(s.all('approvals')).toHaveLength(0)
        expect(s.liveJobs()).toHaveLength(0)
        expect(s.settings.notifications).toBe(false)
      }
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await entry.locator('.brief-chip').click()
      const detail = page.locator('.task-proposal')
      await expect(detail).toContainText('Choose the Cedar print finish')
      await expect(detail.locator('.sources-row button')).toHaveCount(2)
      for (const source of rows) {
        await detail.locator('.sources-row button').filter({ hasText: source.title }).click()
        await expect(page.getByRole('dialog')).toContainText(source.snippet)
        await button(page, 'Close source').click()
      }
      if (process.env.OPENDAWN_PROACTIVE_SHOTS)
        await page.screenshot({ path: join(process.env.OPENDAWN_PROACTIVE_SHOTS, 'sources-' + width + '.png') })
      await button(page, 'Back to tasks').click()
      await expect(page.locator('.task-row').filter({ hasText: 'Choose the Cedar print finish' })).toHaveCount(1)
      await button(page.locator('.tasks-tools'), 'Suggested').click()
      const tasks = page.locator('.task-list')
      const prepare = tasks.getByRole('switch', { name: 'Prepare drafts ahead of time' })
      if (width < 760) await prepare.click()
      await expect(prepare).toBeChecked()
      if (process.env.OPENDAWN_PROACTIVE_SHOTS)
        await page.screenshot({ path: join(process.env.OPENDAWN_PROACTIVE_SHOTS, 'drafts-' + width + '.png') })
      await prepare.click()
      await expect(prepare).not.toBeChecked()
      expect(s.settings.prepare).toBe(false)
      expect(s.all('approvals')).toHaveLength(0)
      await page.goto(opendawn.host)
      await expect(entry).toBeVisible()
      await expect(option).toHaveCount(0)
      await button(entry, 'Start Choose the Cedar print finish').click()
      await expect(page.locator('.task-detail .approval-card')).toContainText('ana@example.org')
      expect(s.all('tasks').filter((t) => t.finding)).toHaveLength(1)
      expect(s.all('approvals').map((a) => a.state)).toEqual(['pending'])
      const card = page.locator('.task-detail .approval-card')
      await expect(button(card, 'Choose account')).toHaveCount(0)
      await expect(button(card, 'Connect Gmail')).toHaveCount(0)
      rows.unshift({
        ...first,
        id: 'latest',
        date: new Date(Date.now() + 1000).toISOString(),
        snippet: 'The press is available.',
      })
      w.runRoutine(s.need('routines', 'checkin'), false)
      w.kick()
      await expect(card).toContainText('The press is available.')
      const draft = s.all('approvals')[0]
      await button(card, 'Preview update').click()
      await expect(card).toContainText('Thanks for the update.')
      expect(s.need('approvals', draft.id)).toEqual(draft)
      await button(card, 'Use updated draft').click()
      await expect(button(card, 'Preview update')).toHaveCount(0)
      await expect(card).toContainText('Thanks for the update.')
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(s.need('approvals', draft.id).state).toBe('pending')
      expect(s.need('approvals', draft.id).evidenceChange).toBeUndefined()
      rows.unshift({ ...rows[0], id: 'simultaneous', snippet: 'I am still checking with the owner.' })
      w.runRoutine(s.need('routines', 'checkin'), false)
      w.kick()
      await expect(card).toContainText('Several messages have the same time.')
      await expect(button(card, 'Keep my wording')).toHaveCount(0)
      await expect(button(card, 'Preview update')).toHaveCount(0)
      await expect(button(card, 'Copy draft')).toBeVisible()
      expect(s.need('approvals', draft.id).state).toBe('pending')
      expect(await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBeTruthy()
    },
  )
