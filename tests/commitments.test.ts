import test from 'node:test'
import assert from 'node:assert/strict'
import { mainId } from '../shared/app.ts'
import { enqueue, newTask } from '../server/intent.ts'
import { recap, commitmentPeriod } from '../server/commitments.ts'
import { appFixture, addChannel, idle, job, workspace } from './harness.ts'

test('weekly commitment recaps quote the author in the right week and link tracked tasks separately', (t) => {
  const s = workspace(t)
  s.meta('preferences', { ...s.settings, timezone: 'Australia/Melbourne' })
  const channel = addChannel(s)
  const privateWork = addChannel(s, 'session')
  const archived = addChannel(s)
  s.patch('channels', archived.id, { archived: true })
  const sunday = Date.parse('2026-12-13T12:59:59Z')
  const now = Date.parse('2026-12-17T02:20:00Z')
  const say = (text: string, at: number, fields: Partial<Parameters<typeof s.addMessage>[0]> = {}) =>
    s.addMessage({ channel: channel.id, role: 'user', text, createdAt: at, ...fields })
  say('I promised to call about last week.', sunday)
  const standalone = say('I will book the room on Thursday.', sunday + 1000)
  say('I’ll reply to Lucy today.', now - 2)
  say('I will not book a hotel.', now - 1)
  say('I will double check if I have time.', now - 2)
  say('Write an email. I will pay the full price.', now - 4)
  say('I will order all the stationery.', now - 5, { role: 'assistant' })
  say('I will handle private paperwork.', now - 6, { internal: true })
  say('I will archive the notes.', now - 8, { channel: archived.id })
  say('I promised to write a private test.', now - 9, { channel: privateWork.id })
  say('I agreed to update the venue quote.', now - 10, { channel: mainId })
  say('I will follow up next year.', now + 1)
  const tracked = newTask(s, { channel: mainId, text: 'Make an agenda' }, 'done')
  s.put('tasks', { ...tracked, createdAt: now - 1000 })
  const request = job(s, 'List what I committed to this week.')
  const result = recap(s, request, now)!
  assert.ok(result.brief)
  assert.equal(result.brief.items.length, 4)
  assert.equal(result.brief.items.find((v) => v.message === standalone.id)?.detail, standalone.text)
  assert.equal(result.brief.items.at(-1)?.task, tracked.id)
  assert.match(result.text!, /reply to Lucy/)
  assert.match(result.text!, /venue quote/)
  assert.doesNotMatch(
    result.text!,
    /pay the|not book|last week|private|next year|stationery|double check|archive the/,
  )
  s.meta('preferences', { ...s.settings, history: false })
  const scoped = recap(s, request, now)!
  assert.equal(scoped.brief?.items.length, 2)
  assert.doesNotMatch(scoped.text!, /reply to Lucy/)
  assert.match(scoped.text!, /Only this conversation/)
})

test('the Friday routine produces a linked local recap without model calls or connected lookups', async (t) => {
  const { store: s, worker, calls } = await appFixture(t)
  const user = s.addMessage({
    channel: mainId,
    role: 'user',
    text: 'I promised to send an outline to Sam by Friday.',
  })
  const reply = enqueue(s, { channel: mainId, text: 'Every Friday at 3 pm, list what I committed to this week.' })
  assert.ok(reply.routine)
  const r = s.need('routines', reply.routine)
  assert.equal(r.kind, 'routine')
  const current = worker.runRoutine(r, false)!
  worker.kick()
  await idle(s)
  const done = s.need('messages', current.id)
  assert.equal(done.status, 'done')
  assert.equal(done.internal, false)
  assert.equal(done.brief?.items[0].message, user.id)
  assert.equal(calls.length, 0)
  assert.equal(s.all('approvals').length, 0)
  const also = enqueue(s, { channel: mainId, text: 'Remind me of my commitments this week.' })
  worker.kick()
  await idle(s)
  assert.equal(s.need('messages', also.id).brief?.items[0].message, user.id)
  assert.equal(s.all('routines').filter((r) => r.kind === 'reminder').length, 0)
  assert.equal(calls.length, 0)
})

test('only explicit recap requests opt in to local commitment retrieval', () => {
  for (const [query, expected] of [
    ['My commitments', 'this week'],
    ['What did I promise yesterday?', 'yesterday'],
    ['What have I committed to last week?', 'last week'],
    ['List what I committed to this week.', 'this week'],
  ]) {
    assert.equal(commitmentPeriod(query), expected)
  }
  for (const item of [
    'What is a commitment?',
    'Summarize the commitments in these emails',
    'List my commitments to Priya',
    'Do not check my commitments',
    'Show my promises in the attached document',
    'What did I commit to in this file?',
    'Draft a commitment letter',
  ])
    assert.equal(commitmentPeriod(item), undefined, item)
})

test('weekly review counts resolved dates rather than later renames and links open tasks', async (t) => {
  const { store: s, worker, calls } = await appFixture(t)
  const routine = s.all('tasks').find((t) => t.title === 'Set up a weekly review')!
  const reply = enqueue(
    s,
    { channel: mainId, text: routine.prompt, task: routine.id, intent: 'task' },
    { noInput: true },
  )
  const r = s.need('routines', reply.routine!)
  const done = newTask(s, { channel: mainId, text: 'Send quote' }, 'input')
  const resolved = s.patch('tasks', done.id, { status: 'done' })
  assert.ok(resolved.resolvedAt)
  const old = newTask(s, { channel: mainId, text: 'Old task' }, 'done')
  s.put('tasks', { ...old, resolvedAt: Date.now() - 15 * 86400000 })
  s.patch('tasks', old.id, { title: 'Renamed old task' })
  const upcoming = newTask(s, { channel: mainId, text: 'Review venue' }, 'later')
  const msg = worker.runRoutine(r, false)!
  worker.kick()
  await idle(s)
  const result = s.need('messages', msg.id)
  assert.equal(calls.length, 0)
  assert.equal(result.link?.type, 'tasks')
  assert.ok(result.brief?.items.some((i) => i.task === upcoming.id && i.detail === 'Up next'))
  assert.ok(result.brief?.items.some((i) => i.task === done.id && i.detail.includes('Resolved')))
  assert.doesNotMatch(result.text, /Renamed|Old task/)
  assert.equal(s.patch('tasks', done.id, { status: 'review' }).resolvedAt, undefined)
})
