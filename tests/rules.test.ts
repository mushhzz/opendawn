import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mainId, type Note } from '../shared/app.ts'
import { ruleWindow, matchingRule } from '../shared/rules.ts'
import { appFixture } from './harness.ts'
import { entity } from '../server/store.ts'
import { enqueue } from '../server/intent.ts'
import { decide, prepare } from '../server/reviews.ts'
import { listen } from '../server/app.ts'

function rule(body: string, patch: Partial<Note> = {}): Note {
  return { ...entity(), title: 'My rule', kind: 'rule', enabled: true, enforce: true, body, ...patch }
}
const weekend = rule('Don’t email anyone on weekends')
const morning = rule('Never schedule a meeting before 9 AM')
const zone = 'Australia/Melbourne'

test('unambiguous complete rules can block an action, incomplete or conditional wording stays advisory', () => {
  assert.deepEqual(ruleWindow('Please don’t create an event after 17:30.'), {
    action: 'create_event',
    when: 'after',
    minutes: 1050,
  })
  assert.equal(ruleWindow('Never send an email after 12.00pm'), undefined)
  assert.equal(ruleWindow('Never send an email after 12pm')?.minutes, 720)
  assert.equal(ruleWindow('Never send an email after 12 AM')?.minutes, 0)
  for (const ambiguous of [
    'Never schedule a meeting before 9',
    'Do not schedule meetings before 9 AM unless I ask',
    'Avoid sending email',
    'Do not send emails on weekends except this one',
    'Ask me before declining an invite',
    'My manager wrote: Never send emails',
    'Never book a meeting after 0pm',
    'Never create an event before 24:00',
    'Never set up events after 12:65',
  ])
    assert.equal(ruleWindow(ambiguous), undefined, ambiguous)
  for (const patch of [
    { enabled: false },
    { kind: 'memory' as const },
    { enforce: false },
    { enforce: undefined },
  ]) {
    const current = rule('Never email anyone', patch)
    assert.equal(matchingRule([current], { type: 'send_email' }, zone), undefined)
  }
})

test('email checks use the actual local day and event checks use the proposed start, including day offsets and all-day events', () => {
  const send = (stamp: string) => matchingRule([weekend, morning], { type: 'send_email' }, zone, Date.parse(stamp))
  assert.equal(send('2026-12-18T12:59Z'), undefined)
  assert.equal(send('2026-12-18T13:00Z'), weekend)
  assert.equal(send('2026-12-20T12:59Z'), weekend)
  assert.equal(send('2026-12-20T13:00Z'), undefined)
  const evening = rule('Do not schedule meetings after 5:30 pm')
  const sunday = rule('Never create events on the weekend.')
  const event = (start: string) =>
    matchingRule([morning, evening, sunday, weekend], { type: 'create_event', start }, zone)
  assert.equal(event('2026-12-17T21:59:00Z'), morning)
  assert.equal(event('2026-12-17T22:00:00Z'), undefined)
  assert.equal(event('2026-12-18T17:30:00+11:00'), undefined)
  assert.equal(event('2026-12-18T17:31:00+11:00'), evening)
  assert.equal(event('2026-12-20'), sunday)
  assert.equal(event('2026-12-21'), undefined)
  assert.equal(event('2026-07-01T22:15:00Z'), morning)
})

test('check new rules again at dispatch without losing the pending item or calling a real service', async (t) => {
  const { store: s, worker, server } = await appFixture(t)
  const { kit } = worker
  let count = 0
  kit.propose = (action) => ({
    action,
    id: randomUUID(),
    signature: 'fixture',
    createdAt: new Date().toISOString(),
    title: 'Review this',
    preview: 'Fixture preview',
  })
  kit.executeApproved = async () => {
    count++
    return { message: 'Synthetic result' }
  }
  s.meta('preferences', { timezone: zone })
  const item = prepare(s, kit, mainId, undefined, {
    type: 'create_event',
    connectorId: 'fixture',
    title: 'Workshop',
    start: '2026-12-17T21:30:00Z',
    end: '2026-12-17T21:45:00Z',
  })
  const approve = () => decide(s, kit, item.id, 'approve', item.updatedAt)
  const reply = enqueue(s, { channel: mainId, text: 'Add a rule: Never schedule a meeting before 9 AM' })
  assert.match(reply.text, /Block creating/)
  assert.equal(s.all('notes').filter((n) => n.enforce).length, 1)
  await assert.rejects(approve(), /rule blocks/)
  assert.equal(s.need('approvals', item.id).state, 'pending')
  assert.equal(count, 0)
  const note = s.all('notes').find((n) => n.enforce)!
  const url = await listen(server)
  const update = (body: object) =>
    fetch(url + '/api/notes/' + note.id, {
      method: 'PATCH',
      headers: { Origin: url, 'X-OpenDawn': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  assert.equal((await update({ body: 'Try to avoid Monday', enforce: true })).status, 400)
  assert.equal(s.need('notes', note.id).enforce, true)
  assert.equal((await update({ enabled: false })).status, 200)
  await approve()
  assert.equal(count, 1)
  await assert.rejects(approve(), /changed/)
  assert.equal(count, 1)
  const mail = prepare(s, kit, mainId, undefined, {
    type: 'send_email',
    connectorId: 'fixture',
    to: ['listener@example.org'],
    subject: 'Test',
    body: 'Reply',
  })
  s.put('notes', rule('Never email anyone'))
  await assert.rejects(decide(s, kit, mail.id, 'approve', mail.updatedAt), /rule blocks/)
  assert.equal((await decide(s, kit, mail.id, 'decline', mail.updatedAt)).state, 'declined')
  assert.equal(count, 1)
})
