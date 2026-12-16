import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Channel } from '../shared/app.ts'
import { button, expect, field, sendMessage, test } from './fixture.ts'

test('a reviewed handoff keeps edits across a stale selection and awaits separate file approval', async ({
  page,
  opendawn,
}) => {
  const garden = await opendawn.api<Channel>('channels', 'POST', { kind: 'session', title: 'Garden' })
  const project = opendawn.instance.worker.projects.get(garden.id)!
  const source = join(project.path, 'index.html')
  writeFileSync(source, '<h1>Original</h1>')
  await opendawn.api('projects/' + garden.id, 'PUT', { paths: ['index.html'] })
  let previews = 0
  page.on('request', (req) => {
    if (req.url().endsWith('/projects/' + garden.id + '/context')) previews++
  })

  await sendMessage(page, 'Tell the Garden coding session to create a page with my draft title.')
  const card = page.getByRole('region', { name: 'Message to Garden' })
  const draft = field(card, 'Message to Garden')
  await expect(card).toContainText('create a page with my draft title.')
  expect(previews).toBe(0)
  await button(card, 'Review message').click()
  await expect(card).toContainText('index.html')
  await expect(card).toContainText('Ollama')
  await expect(card).toContainText('Scratch project')
  await expect(draft).toHaveValue('create a page with my draft title.')
  await draft.fill('Discard this draft.')
  await draft.press('Escape')
  await expect(button(card, 'Review message')).toBeFocused()
  expect(opendawn.log).toHaveLength(0)
  expect((await opendawn.api()).messages.filter((m) => m.channel === garden.id)).toHaveLength(0)

  await button(card, 'Review message').click()
  await expect(draft).toHaveValue('create a page with my draft title.')
  await expect(button(card, 'Send to session')).toBeEnabled()
  const edit = 'Update index.html with my approved title.'
  await draft.fill(edit)
  writeFileSync(source, '<h1>Updated externally</h1>')
  await button(card, 'Send to session').click()
  await expect(card.getByRole('alert')).toContainText('changed')
  expect(opendawn.log).toHaveLength(0)
  await button(card, 'Review again').click()
  await expect(draft).toHaveValue(edit)
  await button(card, 'Send to session').click()
  await expect(card).toContainText('Delivered')
  await expect.poll(() => opendawn.log.length).toBe(1)
  expect(JSON.stringify(opendawn.log[0].messages)).toContain(edit)
  expect(JSON.stringify(opendawn.log[0].messages)).not.toContain('draft title')
  expect(readFileSync(source, 'utf8')).toBe('<h1>Updated externally</h1>')
  await page.reload()
  await expect(card).toContainText('Delivered')
  await expect(button(card, 'Review message')).toHaveCount(0)
  await button(card, 'Open session').click()
  await expect(page.getByRole('region', { name: 'Coding project' })).toBeVisible()
  await expect(page.locator('.chat')).toContainText(edit)
  expect(opendawn.instance.worker.projects.reviews(garden.id)[0].state).toBe('pending')
  expect(readFileSync(source, 'utf8')).toBe('<h1>Updated externally</h1>')
})

test('narrow screens retain the recipient, online model warning, and a way to cancel', async ({ page, opendawn }) => {
  await page.setViewportSize({ width: 320, height: 660 })
  await opendawn.api('channels', 'POST', { kind: 'session', title: 'Plant diary' })
  await sendMessage(page, 'Ask my coding session named Plant diary to review the welcome page.')
  const card = page.getByRole('region', { name: 'Message to Plant diary' })
  await button(card, 'Review message').click()
  await expect(card).toContainText('Ollama')
  // Simulated metadata only. No online model is ever called in this fixture.
  opendawn.instance.store.meta('preferences', {
    ...opendawn.instance.store.settings,
    model: { provider: 'codex', model: '' },
  })
  await expect(card.getByRole('alert')).toContainText('model changed')
  await button(card, 'Review again').click()
  await expect(card).toContainText('Codex')
  await expect(card).toContainText('online provider')
  await expect(card).toContainText('None')
  expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await button(card, 'Cancel').click()
  await expect(button(card, 'Review message')).toBeVisible()
  expect(opendawn.log).toHaveLength(0)
})
