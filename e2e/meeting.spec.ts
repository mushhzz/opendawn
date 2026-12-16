import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, sendMessage } from './fixture.ts'
import { zoned } from '../server/time.ts'

for (const phone of [false, true]) {
  test(
    (phone ? 'phone' : 'desktop') +
      ' overlapping meetings wait for a selection and keep the brief in the original task',
    async ({ page, opendawn }) => {
      if (phone) await page.setViewportSize({ width: 320, height: 640 })
      const { store, worker } = opendawn.instance
      const date = zoned(Date.now(), store.settings.timezone).toPlainDate().toString().replaceAll('-', '')
      for (const [id, title] of ['Gardenia showcase', 'Apricot tasting'].entries()) {
        const agenda = [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'PRODID:-//OpenDawn//QA//EN',
          'BEGIN:VEVENT',
          'UID:example' + id + '@example.org',
          'DTSTAMP:' + date + 'T000000Z',
          'DTSTART:' + date + 'T140000',
          'DTEND:' + date + 'T143000',
          'SUMMARY:' + title,
          'LOCATION:Room ' + (id + 1),
          'END:VEVENT',
          'END:VCALENDAR',
          '',
        ]
        writeFileSync(join(worker.kit.inboxPath, 'meeting' + id + '.ics'), agenda.join('\r\n'))
      }
      await sendMessage(page, 'Pull together a brief on this company before my 2 pm meeting.')
      const options = page.locator('.chat .meeting-options')
      await expect(options.getByRole('button')).toHaveCount(2)
      await expect(options).toContainText('Gardenia')
      expect(opendawn.log).toHaveLength(0)
      const listTasks = async () => (await opendawn.api()).tasks.filter((t) => t.status !== 'suggested')
      const pending = await listTasks()
      expect(pending).toHaveLength(1)
      expect(pending[0].status).toBe('input')
      await options.getByRole('button', { name: /Apricot tasting/ }).click()
      const file = page.locator('.task-detail .file-tile').filter({ hasText: 'Apricot tasting' })
      await expect(file).toBeVisible()
      expect((await listTasks()).map((t) => t.id)).toEqual([pending[0].id])
      expect(opendawn.log).toHaveLength(1)
      const context = opendawn.log[0].messages.at(-1)!.content
      expect(context).toContain('Apricot tasting')
      expect(context).not.toContain('Gardenia')
      await file.click()
      await expect(page.locator('.paper-content h1')).toHaveText('Apricot tasting')
      await expect(page.locator('.paper-content')).toContainText('Room 2')
      await expect(page.locator('.paper-content')).not.toContainText('Room 1')
      await page.reload()
      await expect(page.locator('.paper-content h1')).toHaveText('Apricot tasting')
    },
  )
}
