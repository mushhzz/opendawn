import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mainId } from '../shared/app.ts'
import type { SourceItem } from '../shared/connectors.ts'
import { Worker } from '../server/worker.ts'
import { job, appFixture } from './harness.ts'
import { gmailFixture, headers, rawMessage, threadRow, sender } from './gmail-reply-fixture.ts'
import { reviewUpdate } from '../server/proactive/review.ts'
import { reconcile, flagNewReplies } from '../server/proactive/state.ts'
import { decide, prepare } from '../server/reviews.ts'

const signal = new AbortController().signal
const verify = (w: Worker, a: { id: string; updatedAt: number }, op: Record<string, unknown>) =>
  reviewUpdate(w, a.id, { updatedAt: a.updatedAt, ...op }, signal)
async function bound(t: TestContext, otherSender = false) {
  const g = gmailFixture(t)
  const { store: s, kit } = g
  const first = await kit.detail(g.sourceId)
  const j = job(s, 'Check', 'checkin')
  const task = reconcile(
    s,
    j,
    [first],
    [first],
    [{ items: [first], kind: 'request', title: 'Cedar', quote: 'A question', important: true }],
    Date.now(),
    new Set(),
  ).added[0]
  const original = prepare(s, kit, mainId, task.id, g.plan(first))
  s.patch('tasks', task.id, { status: 'input' })
  s.addMessage({ channel: mainId, task: task.id, approval: original.id, role: 'assistant', text: 'Review here.' })
  const latest = threadRow('next', 120000)
  g.state.original = {
    ...latest,
    raw: rawMessage(
      headers.map((h) =>
        h.startsWith('Message-ID:')
          ? 'Message-ID: <new@sender.example>'
          : h.startsWith('Subject:')
            ? h.replace('Subject: ', 'Subject: Re: ')
            : otherSender && h.startsWith('From:')
              ? 'From: Another <different@example.org>'
              : h,
      ),
      'We can now supply the paper.',
    ),
  }
  g.state.rows.push(latest)
  const reply = await kit.detail(g.signed('next'))
  const detail = kit.detail.bind(kit)
  kit.detail = async (id, ...args) => (id === first.id ? first : detail(id, ...args))
  flagNewReplies(s, [s.need('tasks', task.id)], [reply], [], Date.now())
  const a = s.need('approvals', original.id)
  assert.equal(a.evidenceChange?.sources[0].id, reply.id)
  const worker = new Worker(
    s,
    kit,
    { close: async () => {} } as Worker['browser'],
    {} as Worker['projects'],
    async function* () {
      yield '{"body":"Thanks for confirming."}'
    },
  )
  t.after(() => worker.shutdown())
  return { ...g, a, worker, first, reply }
}

test('only a reviewed update binds the same recipient to a newer Gmail parent and still needs approval', async (t) => {
  const { store: s, a, worker: w, kit, sends, reply } = await bound(t)
  await assert.rejects(decide(s, kit, a.id, 'approve', a.updatedAt), /New information/)
  const preview = await verify(w, a, { mode: 'preview' })
  assert.ok('digest' in preview)
  assert.deepEqual(s.need('approvals', a.id), a)
  await assert.rejects(verify(w, a, { ...preview, mode: 'replace', to: ['other@example.org'] }), /Unrecognized/)
  const saved = await verify(w, a, { ...preview, mode: 'replace' })
  assert.ok('action' in saved && saved.action.type === 'send_email' && saved.action.reply)
  assert.equal(saved.id, a.id)
  assert.equal(saved.action.reply.sourceId, reply.id)
  assert.equal(saved.evidenceChange, undefined)
  assert.deepEqual(saved.action.to, [sender])
  assert.equal(saved.action.body, preview.body)
  assert.equal(saved.state, 'pending')
  assert.equal(s.all('approvals').length, 1)
  assert.deepEqual(s.proposal(a.id).action, saved.action)
  assert.equal(s.all('messages').find((m) => m.approval === a.id)?.sources?.[0].id, reply.id)
  await assert.rejects(verify(w, a, { mode: 'keep' }), /changed/)
  assert.equal(sends.length, 0)
})

test('holding a draft is mandatory when a new sender joins the thread', async (t) => {
  const { store: s, a, worker: w, sends } = await bound(t, true)
  await assert.rejects(verify(w, a, { mode: 'preview' }), /does not match/)
  await assert.rejects(verify(w, a, { mode: 'keep' }), /does not match/)
  assert.deepEqual(s.need('approvals', a.id), a)
  assert.equal(sends.length, 0)
})

test('archiving a channel during a review blocks further model and provider reads', async (t) => {
  const { store: s, a, worker: w } = await bound(t)
  s.patch('channels', mainId, { archived: true })
  let reads = 0
  w.kit.detail = async () => {
    reads++
    throw Error('No read expected')
  }
  await assert.rejects(verify(w, a, { mode: 'preview' }), /changed/)
  await assert.rejects(verify(w, a, { mode: 'keep' }), /changed/)
  assert.equal(reads, 0)
  assert.deepEqual(s.need('approvals', a.id), a)
})

test('an edit during generation cancels replacement and leaves the new evidence attached', async (t) => {
  const { store: s, kit, a, worker: w } = await bound(t)
  w.stream = async function* () {
    if (a.action.type === 'send_email') prepare(s, kit, a.channel, a.task, { ...a.action, body: 'Owner edit' }, a)
    yield '{"body":"model version"}'
  }
  await assert.rejects(verify(w, a, { mode: 'preview' }), /changed/)
  const edited = s.need('approvals', a.id)
  assert.ok(edited.action.type === 'send_email')
  assert.equal(edited.action.body, 'Owner edit')
  assert.deepEqual(edited.evidenceChange, a.evidenceChange)
  const saved = await verify(w, edited, { mode: 'keep' })
  assert.ok('action' in saved && saved.action.type === 'send_email')
  assert.equal(saved.action.body, 'Owner edit')
  assert.equal(saved.state, 'pending')
})

test('private related messages never enter a preview and even a silent detail change invalidates it', async (t) => {
  const {
    store: s,
    worker: w,
    calls,
  } = await appFixture(t, async function* () {
    yield '{"body":"Thanks for checking."}'
  })
  const row: SourceItem = {
    kind: 'mail',
    connectorId: 'in',
    id: 'one',
    source: 'Inbox',
    from: 'Alex <alex@example.org>',
    date: '2026-12-17T10:00:00Z',
    threadId: 'a',
    title: 'Sample',
    snippet: 'Could you check?',
  }
  const other = { ...row, id: 'two', threadId: 'b', from: 'Jo <jo@example.org>', snippet: 'Private estimate 1234' }
  const copied = {
    ...row,
    id: 'cc',
    date: '2026-12-17T09:30:00Z',
    from: 'Alex <alex@example.org>, Jo <jo@example.org>',
    snippet: 'Shared estimate 9999',
  }
  const latest = { ...other, id: 'three', date: '2026-12-17T11:00:00Z', snippet: 'Private estimate 5678' }
  const rows = [row, other, copied]
  const j = job(s, 'Check', 'checkin')
  const task = reconcile(
    s,
    j,
    rows,
    rows,
    [{ items: rows, kind: 'request', title: 'Paper', quote: 'Check', important: false }],
    Date.now(),
    new Set(),
  ).added[0]
  const review = prepare(s, w.kit, mainId, task.id, {
    type: 'draft_email',
    subject: 'Paper',
    body: 'My wording',
    to: ['alex@example.org'],
  })
  s.patch('tasks', task.id, { status: 'input' })
  w.kit.list = () => [
    { id: 'in', name: 'Inbox', kind: 'folder', sources: ['mail'], actions: [], createdAt: '2026-01-01' },
  ]
  w.kit.detail = async (id) => [...rows, latest].find((row) => row.id === id)!
  flagNewReplies(s, [task], [latest], [], Date.now())
  const a = s.need('approvals', review.id)
  const preview = await verify(w, a, { mode: 'preview' })
  assert.ok('digest' in preview)
  assert.doesNotMatch(JSON.stringify(calls), /5678|1234|9999|jo@example.org/)
  assert.equal(a.evidenceChange?.sources[0].id, latest.id)
  latest.snippet = 'Another estimate'
  await assert.rejects(verify(w, a, { ...preview, mode: 'replace' }), /changed/)
  assert.deepEqual(s.need('approvals', a.id), a)
  w.kit.list = () => []
  await assert.rejects(verify(w, a, { mode: 'keep' }), /unavailable/)
  assert.equal(s.need('approvals', a.id).state, 'pending')
})

test('distinct Gmail replies at a shared timestamp hold the review once until a newer message arrives', async (t) => {
  const { store: s, a, worker: w, reply, sends } = await bound(t)
  const task = s.need('tasks', a.task!)
  const tied = { ...reply, id: 'different', snippet: 'This still needs a decision.' }
  const scan = (...items: SourceItem[]) => flagNewReplies(s, [task], items, [], Date.now())
  assert.equal(scan(tied).size, 1)
  const held = s.need('approvals', a.id)
  assert.equal(held.evidenceChange?.conflicts?.length, 1)
  assert.equal(held.evidenceChange?.settled, false)
  assert.equal(scan(reply, tied).size, 0)
  assert.equal(scan(tied, reply).size, 0)
  assert.deepEqual(s.need('approvals', a.id), held)
  await assert.rejects(verify(w, held, { mode: 'preview' }), /same time/)
  await assert.rejects(verify(w, held, { mode: 'keep' }), /same time/)
  const next = { ...reply, id: 'later', date: new Date(Date.parse(reply.date) + 1).toISOString() }
  assert.equal(scan(tied, next).size, 1)
  const latest = s.need('approvals', a.id)
  assert.equal(latest.evidenceChange?.conflicts, undefined)
  assert.equal(latest.evidenceChange?.sources[0].id, 'later')
  assert.equal(scan(reply, tied, next).size, 0)
  assert.equal(sends.length, 0)
})
