import { AxeBuilder } from '@axe-core/playwright'
import { test, expect, button, sendMessage } from './fixture.ts'
import { mailAccount, suggestedTask } from '../tests/task-list-fixture.ts'
import { addChannel, idle } from '../tests/harness.ts'

test('earlier suggestions are linked separately without stale quotes or a start button', async ({
  page,
  opendawn,
}) => {
  const { store: s, worker: w } = opendawn.instance
  await page.setViewportSize({ width: 375, height: 840 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { task } = suggestedTask(s, 1)
  w.kit.list = () => [mailAccount]
  w.kit.recent = async () => ({ items: [], errors: [], truncated: false })
  const message = w.runRoutine(s.need('routines', 'brief'), false)!
  w.kick()
  await idle(s)
  expect(s.need('messages', message.id).brief?.earlier).toHaveLength(1)
  const group = page.getByRole('group', { name: 'Earlier suggestions' })
  await expect(group).toContainText('Approve the Oriole artwork')
  await expect(group).toContainText('Important')
  await expect(group).toContainText('recheck')
  await expect(group).not.toContainText(task.summary)
  await expect(button(group, 'Start')).toHaveCount(0)
  expect(await group.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  const audit = await new AxeBuilder({ page })
    .include('.brief-earlier')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(audit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  s.patch('tasks', task.id, { channel: addChannel(s).id, title: 'Moved private title' })
  await expect(group).toContainText('changed since this brief')
  await expect(group).not.toContainText('Moved private title')
})

test('a first-turn recommendation shows only its own evidence among the numbered tasks', async ({
  page,
  opendawn,
}) => {
  await page.setViewportSize({ width: 375, height: 840 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { store: s, worker: w } = opendawn.instance
  const items = Array.from({ length: 7 }, (_, n) => suggestedTask(s, n + 1))
  w.kit.list = () => [mailAccount]
  w.stream = async function* (r) {
    if (r.system.includes('Choose intent before view')) yield '{"intent":"recommend","view":"next"}'
    else yield 'Unexpected turn'
  }
  await sendMessage(page, 'What should I do first?')
  const card = page.getByRole('group', { name: 'Tasks in this chat' })
  const rows = card.getByRole('listitem')
  await expect(rows).toHaveCount(6)
  await expect(card.locator('.list-position')).toHaveText(['1', '2', '3', '4', '5', '6'])
  await expect(card.locator('.task-evidence')).toHaveCount(1)
  await expect(rows.first()).toContainText(items[0].row.snippet)
  await expect(card).not.toContainText(items[1].row.snippet)
  await expect(button(card, 'Show more tasks')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  const audit = await new AxeBuilder({ page })
    .include('.chat-task-list')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(audit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
  await sendMessage(page, 'Why did you flag #2?')
  const focus = page.getByRole('group', { name: 'Task details' })
  await expect(focus).toContainText(items[1].row.snippet)
  await expect(focus).not.toContainText(items[0].row.snippet)
})

for (const width of [1280, 375]) {
  test('numbered task links, changes and paging stay in chat at ' + width, async ({ page, opendawn }) => {
    await page.setViewportSize({ width, height: 850 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { store: s, worker: w } = opendawn.instance
    const items = Array.from({ length: 8 }, (_, n) => suggestedTask(s, n + 1))
    const reads: string[] = []
    w.kit.list = () => [mailAccount]
    w.kit.detail = async (id) => {
      reads.push(id)
      return items.find((i) => i.row.id === id)!.row
    }
    w.stream = async function* (r) {
      const tool = r.tools?.[0]
      if (tool?.definition.name === 'list_tasks') tool.call = { view: 'suggested' }
      else if (tool?.definition.name === 'update_tasks') tool.call = { changes: [{ id: '2', action: 'complete' }] }
      else if (r.system.includes('actions array')) yield '{"actions":["complete"]}'
      else yield '{}'
    }
    const cards = page.getByRole('group', { name: 'Tasks in this chat' })
    const chat = page.locator('.chat')
    await sendMessage(page, 'What tasks have you suggested for me?')
    await expect(cards).toHaveCount(1)
    const first = cards.first()
    const rows = first.getByRole('listitem')
    await expect(rows).toHaveCount(6)
    await expect(rows.first()).toContainText('Approve the Oriole artwork')
    await expect(rows.first()).toContainText('Important')
    await expect(rows.nth(1)).toContainText('Choose the Cedar print finish')
    await expect(rows.nth(1)).toContainText('Due')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await first.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    const audit = await new AxeBuilder({ page })
      .include('.chat-task-list')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(audit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
    await button(first, 'Show more tasks').click()
    await expect(cards).toHaveCount(2)
    const next = cards.last().getByRole('listitem')
    await expect(next).toHaveCount(2)
    await expect(next.nth(1)).toContainText('Check delivery 8')
    s.patch('tasks', items[6].task.id, { channel: addChannel(s).id, title: 'Private moved task' })
    await expect(next.nth(0)).toContainText('Task no longer available here')
    await expect(chat).not.toContainText('Private moved task')
    await sendMessage(page, 'Why did you flag #2?')
    const details = page.getByRole('group', { name: 'Task details' })
    await expect(details).toContainText('Check delivery 8')
    await expect(details).toContainText(items[7].row.snippet)
    await expect(details.locator('.sources-row button')).toHaveCount(1)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await details.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    const detailAudit = await new AxeBuilder({ page })
      .include('.chat-task-list')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(detailAudit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
    await sendMessage(page, 'Mark it done')
    await expect(chat).toContainText('Marked “Check delivery 8” done.')
    await expect(next.nth(1)).toContainText('Resolved')
    await expect(details).not.toContainText(items[7].row.snippet)
    await expect(button(next.nth(1), 'Start')).toHaveCount(0)
    expect(s.need('tasks', items[1].task.id).status).toBe('suggested')
    expect(reads).toEqual([])
    await button(rows.first(), 'Start').click()
    await expect.poll(() => reads).toEqual([items[0].row.id])
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(button(rows.first(), 'Start')).toHaveCount(0)
    expect(
      s
        .all('jobs')
        .filter((j) => j.task)
        .map((j) => j.task),
    ).toEqual([items[0].task.id])
  })
}
