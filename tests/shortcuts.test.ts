import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { mainId, type Message } from '../shared/app.ts'
import { listen } from '../server/app.ts'
import { history } from '../server/context.ts'
import { enqueue } from '../server/intent.ts'
import { shortcut } from '../server/shortcuts.ts'
import { workspace, appFixture, idle, job, addChannel } from './harness.ts'

test('navigation prompts open the relevant local view without sending any data', (t) => {
  const s = workspace(t)
  const commands = [
    ['Find sources on bottlebrush trees', 'web'],
    ['Please research purple coneflowers and write a report', 'web'],
    ['Search the web for native bees in Victoria', 'web'],
    ['Check Stripe for unpaid invoices and draft reminder emails for me to approve.', 'invoices'],
    ['Review overdue invoices', 'invoices'],
    ['Please review my overdue QuickBooks Online invoices', 'quickbooks'],
    ['Show Docusign agreements waiting on signatures', 'docusign'],
    ['Import an existing Excel workbook', 'import'],
    ['Open a PDF', 'import'],
    ['Search my past chats', 'past'],
    ['Open plugins', 'plugins'],
  ] as const
  for (const [text, type] of commands) {
    const m = enqueue(s, { text, channel: mainId })
    assert.equal(m.link?.type, type, text)
    assert.equal(m.command, true)
    if (text.includes('coneflowers') && m.link?.type === 'web') assert.equal(m.link.query, 'purple coneflowers')
  }
  for (const text of [
    'Write a guide on unpaid invoices',
    'Show a tutorial for Docusign envelopes',
    'Search my mail for QuickBooks invoices',
    'Do not open a Docusign report',
    'Draft a reminder about an invoice to Priya',
    'Search my mail for lost invoices',
    'Research https://example.com',
    'Research my notes on the customer',
    'What is a coding session?',
    'Please never start a coding session',
    'Look at this workbook',
    'Research this for me',
    'Do not open my past chats',
    'Explain how to check Stripe invoices',
  ]) {
    assert.equal(shortcut(s, { channel: mainId, text }), undefined, text)
  }
  assert.equal(s.liveJobs().length, 0)
  assert.equal(s.all('approvals').length, 0)
  const past = history(s, job(s, 'More about coneflowers'))
  assert.equal(past.relevant.length, 0)
  assert.equal(past.recent.length, 0)
})

test('an explicit chat handoff starts one isolated session and queues only its requested work', async (t) => {
  const fixture = await appFixture(t, async function* () {
    yield JSON.stringify({
      summary: 'A small web app',
      files: [{ path: 'index.html', content: '<h1>Seashell</h1>' }],
    })
  })
  const { store: s, worker } = fixture
  const origin = await listen(fixture.server)
  const idempotencyKey = randomUUID()
  const text = 'Start a new Claude Code session called Port Melbourne to build a small HTML page called Seashell.'
  const call = async () => {
    const r = await fetch(origin + '/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OpenDawn': '1', Origin: origin },
      body: JSON.stringify({ channel: mainId, text, idempotencyKey }),
    })
    assert.ok(r.ok)
    return (await r.json()) as Message
  }
  const card = await call()
  assert.equal((await call()).id, card.id)
  assert.ok(card.link?.type === 'session')
  const id = card.link.id
  assert.equal(s.need('channels', id).title, 'Port Melbourne')
  await idle(s)
  assert.equal(worker.projects.list().length, 1)
  const project = worker.projects.get(id)!
  assert.equal(project.scratch, true)
  assert.deepEqual(readdirSync(project.path), [])
  assert.equal(fixture.calls.length, 1)
  assert.match(fixture.calls[0].messages.at(-1)!.content, /build a small HTML page called Seashell/)
  const answer = s.all('messages').findLast((m) => m.channel === id)!
  assert.ok(answer.projectReview)
  const follow = enqueue(s, { channel: mainId, text: 'Return to my coding session named Port Melbourne' })
  assert.deepEqual(follow.link, { type: 'session', id })
  const other = history(s, job(s, 'What was the Seashell page?'))
  assert.doesNotMatch(JSON.stringify(other), /Seashell|Port Melbourne/)
  const byPath = enqueue(
    s,
    { channel: mainId, text: 'Start a coding session in /Users/me/Files' },
    { projects: worker.projects },
  )
  assert.equal(byPath.link?.type, 'newSession')
  assert.equal(worker.projects.list().length, 1)
})

test('conversational commands inside a coding session leave shared memory and scheduled work intact', (t) => {
  const s = workspace(t)
  const session = addChannel(s, 'session')
  for (const text of [
    'Remember this build uses a secret codename',
    'Show my memories',
    'Add a rule: always say hello',
    'Pause background work',
    'Remind me tomorrow at 9am to patch the job',
  ]) {
    const response = enqueue(s, { channel: session.id, text })
    assert.match(response.text, /coding session keeps/)
  }
  assert.equal(s.all('notes').length, 0)
  assert.equal(s.settings.background, true)
  assert.equal(s.all('routines').length, 2)
  assert.equal(s.liveJobs().length, 0)
})
