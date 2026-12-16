import assert from 'node:assert/strict'
import test from 'node:test'
import { mainId, type Message } from '../shared/app.ts'
import type { Connector } from '../shared/connectors.ts'
import { checkQuiet, changeFollowCheck, settleChecks } from '../server/quiet.ts'
import { entity, type Store } from '../server/store.ts'
import { addChannel, appFixture, idle, job, workspace } from './harness.ts'

const now = Date.parse('2026-12-16T13:00:00Z')
const day = 86_400_000
const signal = new AbortController().signal
const empty = {
  list: () => [],
  threadActivity: async () => {
    throw new Error('no provider access')
  },
}
const account: Connector = {
  name: 'Pat',
  kind: 'google',
  id: 'test-mail',
  createdAt: '2026-11-01',
  actions: ['send_email'],
  sources: ['mail'],
  google: { services: ['gmail'], sendMail: true },
}
function say(s: Store, fields: Partial<Message> = {}) {
  return s.addMessage({
    channel: mainId,
    role: 'user',
    text: 'I’ll confirm the room with Rowan.',
    createdAt: now - 3 * day,
    ...fields,
  })
}
function sent(s: Store) {
  const a = s.put('approvals', {
    ...entity(),
    channel: mainId,
    state: 'approved',
    title: 'Accepted',
    preview: 'private envelope',
    action: {
      type: 'send_email',
      connectorId: account.id,
      to: ['visitor@example.org'],
      subject: 'Catering',
      body: 'private message',
    },
    result: { message: 'Accepted', id: 'only-the-receipt' },
  })
  return say(s, { role: 'assistant', text: 'Sent.', approval: a.id })
}
const approve = (m: Message, action = 'message') => ({ updatedAt: m.updatedAt, action })

test('promises are opt-in, scoped, recent, unanswered and have no new model call', async (t) => {
  const s = workspace(t)
  const c = addChannel(s)
  const j = job(s, 'A check-in', 'checkin')
  const pending = say(s)
  const other = say(s, { channel: c.id, text: 'I promised to contact Robin.' })
  say(s, { channel: addChannel(s, 'session').id })
  const hidden = addChannel(s)
  say(s, { channel: hidden.id })
  s.patch('channels', hidden.id, { archived: true })
  const replied = say(s, { text: 'I’ll pick up the key.' })
  say(s, { text: 'Handled.', quote: replied.id })
  for (const m of [
    { status: 'writing' as const },
    { role: 'assistant' as const },
    { attachments: ['a'] },
    { internal: true },
    { task: 't' },
    { createdAt: now - day },
    { createdAt: now - 8 * day },
    { command: true },
    { memoryControl: true },
    { text: 'I will not forget.' },
    { text: 'Draft a letter. I will reply.' },
    { text: '> I’ll pay him.' },
    { text: 'I will book if Frances agrees.' },
  ])
    say(s, m)
  assert.deepEqual(await checkQuiet(s, empty, j, signal, now), [])
  s.meta('preferences', { ...s.settings, quietFollowUp: true })
  const due = await checkQuiet(s, empty, j, signal, now)
  assert.deepEqual(
    due.map((d) => d.origin),
    [pending.id, other.id],
  )
  assert.doesNotMatch(JSON.stringify(due), /Rowan|Robin/)
  s.meta('preferences', { ...s.settings, history: false })
  const refs = settleChecks(s, empty, j, due, now)
  assert.deepEqual(
    refs.map((v) => v.message),
    [pending.id],
  )
  assert.deepEqual(settleChecks(s, empty, j, due, now), [])
  assert.deepEqual(await checkQuiet(s, empty, j, signal, now + day - 1), [])
  const tomorrow = await checkQuiet(s, empty, j, signal, now + day)
  assert.equal(tomorrow.length, 1)
  assert.equal(s.need('messages', tomorrow[0].origin).createdAt, now - day)
  assert.equal(s.need('messages', other.id).followCheck, undefined)
  s.meta('preferences', { ...s.settings, history: true })
  const next = await checkQuiet(s, empty, j, signal, now)
  say(s, { channel: c.id, text: 'Got it', quote: other.id })
  assert.deepEqual(settleChecks(s, empty, j, next, now), [])
})

test('an explicit check can be postponed, stopped or removed without resurfacing a promise', async (t) => {
  const s = workspace(t)
  s.meta('preferences', { ...s.settings, quietFollowUp: true })
  const j = job(s, 'A brief', 'brief')
  const first = say(s)
  assert.throws(() => changeFollowCheck(s, empty, first.id, { ...approve(first), address: 'arbitrary' }))
  const scheduled = changeFollowCheck(s, empty, first.id, approve(first), now)
  assert.throws(() => changeFollowCheck(s, empty, first.id, approve(first, 'close'), now))
  assert.equal(scheduled.followCheck?.at, now + 2 * day)
  assert.deepEqual(await checkQuiet(s, empty, j, signal, now + 2 * day - 1), [])
  const due = await checkQuiet(s, empty, j, signal, now + 2 * day)
  const refs = settleChecks(s, empty, j, due, now + 2 * day)
  assert.equal(refs[0].message, first.id)
  const shown = s.need('messages', first.id)
  const next = changeFollowCheck(s, empty, first.id, approve(shown, 'tomorrow'), now + 2 * day)
  assert.notEqual(refs[0].check, next.followCheck?.id)
  const later = await checkQuiet(s, empty, j, signal, now + 3 * day)
  changeFollowCheck(s, empty, first.id, approve(next, 'close'), now + 3 * day)
  assert.deepEqual(settleChecks(s, empty, j, later, now + 3 * day), [])
  assert.deepEqual(await checkQuiet(s, empty, j, signal, now + 4 * day), [])
  const hidden = say(s, { channel: addChannel(s, 'session').id })
  assert.throws(() => changeFollowCheck(s, empty, hidden.id, approve(hidden), now))
  assert.throws(() => changeFollowCheck(s, empty, first.id, approve(s.need('messages', first.id), 'gmail'), now))
})

test('an explicit Gmail receipt checks only its original account and never claims an unreadable conversation is quiet', async (t) => {
  const s = workspace(t)
  const j = job(s, 'A check-in', 'checkin')
  let calls = 0,
    available = true
  const kit = {
    list: () => (available ? [account] : []),
    threadActivity: async (id: string, key: string) => {
      calls++
      assert.equal(id, account.id)
      assert.equal(key, 'only-the-receipt')
      if (calls === 2) throw new Error('Do not disclose any provider diagnostics.')
      return calls === 1
    },
  }
  const results = []
  for (const expected of ['activity', 'unavailable', 'shown', 'unavailable']) {
    const m = sent(s)
    assert.equal((await checkQuiet(s, kit, j, signal, now)).length, 0)
    changeFollowCheck(s, kit, m.id, approve(m, 'gmail'), now - 2 * day)
    if (calls === 3) available = false
    const due = await checkQuiet(s, kit, j, signal, now)
    const refs = settleChecks(s, kit, j, due, now)
    assert.equal(s.need('messages', m.id).followCheck?.status, expected)
    assert.equal(refs.length, expected === 'activity' ? 0 : 1)
    results.push({ due, refs })
  }
  assert.equal(calls, 3)
  assert.doesNotMatch(JSON.stringify(results), /visitor|provider diagnostics|Catering|receipt|private/)
  assert.deepEqual(await checkQuiet(s, kit, j, signal, now + day), [])
})

test('cancel during Gmail read, lost permission and aborted jobs prevent a late result', async (t) => {
  const s = workspace(t)
  const j = job(s, 'A check-in', 'checkin')
  const m = sent(s)
  const handle = Promise.withResolvers<boolean>()
  let disabled = false
  const kit = { list: () => (disabled ? [] : [account]), threadActivity: () => handle.promise }
  const active = changeFollowCheck(s, kit, m.id, approve(m, 'gmail'), now - 3 * day)
  const due = checkQuiet(s, kit, j, signal, now)
  changeFollowCheck(s, kit, m.id, approve(active, 'close'), now)
  handle.resolve(false)
  assert.deepEqual(settleChecks(s, kit, j, await due, now), [])
  const second = sent(s)
  changeFollowCheck(s, kit, second.id, approve(second, 'gmail'), now - 3 * day)
  await assert.rejects(checkQuiet(s, kit, j, AbortSignal.abort(), now))
  const result = await checkQuiet(s, kit, j, signal, now)
  disabled = true
  assert.equal(settleChecks(s, kit, j, result, now).length, 1)
  assert.equal(s.need('messages', second.id).followCheck?.status, 'unavailable')
})

test('the scheduled worker surfaces a link once, then leaves the next quiet check-in silent', async (t) => {
  const { store: s, worker: w, calls } = await appFixture(t)
  const m = say(s, { createdAt: Date.now() - 4 * day })
  changeFollowCheck(s, empty, m.id, approve(m), Date.now() - 3 * day)
  for (const expected of [true, false]) {
    const reply = w.runRoutine(s.need('routines', 'checkin'), false)!
    w.kick()
    await idle(s)
    const done = s.need('messages', reply.id)
    assert.equal(Boolean(done.internal), !expected)
    assert.equal(done.quietLinks?.[0]?.message, expected ? m.id : undefined)
    assert.doesNotMatch(done.text, /Rowan/)
  }
  assert.equal(calls.length, 0)
})
