import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { enqueue, plan, actionType, makeKind } from '../server/intent.ts'
import { splitObjective } from '../server/objectives.ts'
import { version } from '../server/files.ts'
import { listen } from '../server/app.ts'
import { mainId } from '../shared/app.ts'
import { addChannel, appFixture, idle, workspace } from './harness.ts'
import { removeTask } from '../server/workspace.ts'

const split = (text: string) =>
  splitObjective(
    { text, channel: mainId },
    (part) => actionType({ channel: mainId, text: part }) || makeKind(part),
  )

test('explicit paired deliverables support numbered steps, one shared subject or separate verbs', () => {
  assert.deepEqual(split('Create a slide deck and draft a separate email.'), [
    'Create a slide deck',
    'draft a separate email',
  ])
  assert.deepEqual(split('Make a slide deck and an email draft for our fundraiser.'), [
    'Make a slide deck for our fundraiser',
    'Draft an email for our fundraiser',
  ])
  assert.deepEqual(split('1. Create a website\n2. Prepare a spreadsheet\n3. Make a proposal'), [
    'Create a website',
    'Prepare a spreadsheet',
    'Make a proposal',
  ])
  for (const text of [
    'Write a report with a title and add a paragraph.',
    'How can I create a slide deck and draft an email?',
    'If it rains, create a checklist and send a reply.',
    'Create a deck and do not send an email.',
    'Prepare a document about "design a web app and create a deck".',
    'Make a spreadsheet and create a deck and write a report and make a poster and draft a reply.',
    'Every Tuesday, create a deck and draft an email.',
    'Create a document and add a heading.',
  ])
    assert.equal(split(text), undefined, text)
})
test('compound requests keep one user message and one review per output across duplicate submissions', async (t) => {
  const {
    store: s,
    worker: w,
    calls,
  } = await appFixture(t, async function* (request) {
    if (request.system.includes('email draft'))
      yield JSON.stringify({
        subject: 'Launch agenda',
        body: 'Please review the deck.',
        to: ['invented@example.org'],
      })
    else
      yield JSON.stringify({
        title: 'Wildflower agenda',
        subtitle: 'First meeting',
        slide2: 'Planting | Choose seeds | Check soil',
        slide3: 'Schedule | Create roster | Set next meeting',
      })
  })
  const c = {
    text: 'Create a 3-slide deck about wildflowers, then draft an email to sam@example.org about it.',
    channel: mainId,
    idempotencyKey: randomUUID(),
  }
  const result = enqueue(s, c)
  assert.equal(enqueue(s, c).id, result.id)
  assert.equal(result.plan?.length, 2)
  assert.equal(s.all('messages').filter((m) => m.role === 'user').length, 1)
  const [deckId, mailId] = result.plan!
  w.kick()
  await idle(s)
  assert.equal(calls.length, 2)
  const deck = s.need('tasks', deckId),
    mail = s.need('tasks', mailId)
  assert.equal(deck.objective, mail.objective)
  assert.equal(deck.status, 'review', deck.summary)
  assert.equal(mail.status, 'input', mail.summary)
  assert.ok(deck.artifact)
  assert.match(version(s, deck.artifact).body, /Choose seeds/)
  assert.match(calls[1].messages.at(-1)!.content, /Choose seeds/)
  assert.doesNotMatch(calls[0].messages.at(-1)!.content, /sam@example.org/)
  const approval = s.all('approvals')[0]
  assert.equal(approval.state, 'pending')
  assert.equal(approval.action.type, 'draft_email')
  assert.deepEqual(approval.action.to, ['sam@example.org'])
  assert.equal(approval.task, mailId)
  removeTask(s, mail)
  assert.deepEqual(s.need('messages', result.id).plan, [deckId])
  assert.equal(s.need('artifacts', deck.artifact).version, 1)
})
test('retrying one failed part reuses only its task, leaving the successful document intact', async (t) => {
  let fail = true
  const {
    store: s,
    worker: w,
    calls,
    server,
  } = await appFixture(t, async function* (request) {
    if (request.system.includes('email draft')) {
      if (fail) throw new Error('Temporary outage')
      yield JSON.stringify({ subject: 'Schedule', body: 'A short reply.' })
    } else yield '# Volunteer roster\n\nArrive at 10.'
  })
  const url = await listen(server)
  const result = enqueue(s, {
    text: 'Create a document about volunteer schedules and draft a separate email.',
    channel: mainId,
  })
  w.kick()
  await idle(s)
  const [one, two] = result.plan!
  const file = s.need('tasks', one).artifact!
  const error = s.all('messages').find((m) => m.task === two && m.status === 'error')!
  assert.match(error.error!, /Temporary outage/)
  fail = false
  const response = await fetch(url + '/api/messages/' + error.id + '/retry', {
    method: 'POST',
    headers: { 'X-OpenDawn': '1', Origin: url, 'Content-Type': 'application/json' },
    body: '{}',
  })
  assert.equal(response.status, 200)
  await idle(s)
  assert.equal(calls.length, 3)
  assert.equal(s.need('tasks', two).status, 'input')
  assert.equal(s.need('artifacts', file).version, 1)
  assert.equal(s.all('artifacts').length, 1)
  assert.equal(s.all('approvals').length, 1)
  assert.equal(s.all('tasks').filter((t) => t.objective).length, 2)
})
test('unrelated links in email or code never request browsing and meeting deliverables stay files', (t) => {
  const s = workspace(t)
  const channel = s.need('channels', mainId)
  const mode = (text: string) => plan(s, { text, channel: mainId }, channel, undefined)
  assert.equal(mode('Draft an email with this link https://example.org/'), 'action')
  assert.equal(mode('Here is a link I saved https://example.org/'), 'answer')
  assert.equal(mode('Read the page at https://example.org/'), 'browser')
  assert.equal(mode('Create a report for the meeting'), 'artifact')
  assert.equal(mode('Schedule a meeting tomorrow at 10 am.'), 'action')
  assert.equal(makeKind('Design a website for a bakery.'), 'page')
  for (const text of [
    'Add to Apple Reminders a meeting tomorrow at 9am without guests.',
    'Create an Apple Reminder to buy paper.',
    'Add an Apple Reminder to call Sam tomorrow at 4 pm.',
    'Please remind me to buy apples in Apple Reminders tomorrow at 9 am.',
    'In Apple Reminders, create a reminder to buy milk.',
  ]) {
    const out = enqueue(s, { text, channel: mainId })
    const job = s.jobForMessage(out.id)!
    assert.equal(job.mode, 'action', text)
    assert.equal(actionType(job.compose), 'reminder')
  }
  assert.equal(mode('Which Apple Reminders are overdue?'), 'answer')
  assert.equal(mode('Write a guide to Apple Reminders.'), 'artifact')
  assert.equal(mode('Create an event in Apple Calendar to review the proposal.'), 'action')
  assert.equal(actionType({ text: 'Remind me tomorrow at 9 to buy apples.', channel: mainId }), undefined)
  const ordinary = enqueue(s, { text: 'Remind me to buy apples tomorrow at 9 am.', channel: mainId })
  assert.ok(ordinary.routine)
  assert.throws(() => mode('Open http://localhost:4417/'), /public/)
  const session = addChannel(s, 'session')
  assert.equal(plan(s, { text: 'Review https://example.org', channel: session.id }, session, undefined), 'session')
})
