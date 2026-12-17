import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import type { Connector, SourceItem } from '../shared/connectors.ts'
import { mainId } from '../shared/app.ts'
import { assess } from '../server/proactive/assess.ts'
import { candidates, reconcile } from '../server/proactive/state.ts'
import { renderUpdate } from '../server/proactive/brief.ts'
import { checkReply } from '../server/proactive/replies.ts'
import { appFixture, idle, job, workspace } from './harness.ts'

const zone = 'Australia/Melbourne'
const now = Date.parse('2026-12-17T09:20:00+11:00')
function mail(id: string, title: string, snippet: string, overrides: Partial<SourceItem> = {}): SourceItem {
  return {
    id,
    title,
    snippet,
    date: new Date(now).toISOString(),
    source: 'Test',
    kind: 'mail',
    connectorId: 'account',
    from: 'Ana <ana@example.org>',
    threadId: id,
    ...overrides,
  }
}
const finish = mail(
  'ana',
  'Cedar print run',
  'The press is on hold until you choose the print finish. Matte or gloss by noon?',
)
const second = mail('jo', 'Cedar finish', 'Our printer is waiting on the Cedar finish too.', {
  from: 'Jo <jo@example.org>',
})
const budget = mail('budget', 'Cedar budget', 'I’ll send Sam the revised Cedar budget by Friday.', {
  sentByMe: true,
  to: ['Sam'],
})
const booking = mail('venue', 'Room booking', 'Sorted, thanks for booking the room.')
const promo = mail('promo', 'Today only', 'Our sale ends today. Act now!', { promotion: true })
const decision = {
  refs: [1, 2],
  kind: 'decision',
  title: 'Choose Cedar print finish',
  quote: 'The press is on hold until you choose the print finish.',
  due: 'by noon',
  priority: 'now',
}
const commitment = {
  refs: [3],
  kind: 'commitment',
  title: 'Send Sam the revised Cedar budget',
  quote: "I'll send Sam the revised Cedar budget by Friday.",
  due: 'by Friday',
  priority: 'later',
}
const account: Connector = {
  id: 'account',
  name: 'Mail',
  createdAt: '2026-01-01',
  kind: 'google',
  sources: ['mail'],
  google: { services: ['gmail'] },
  actions: [],
}
const ac = new AbortController()

async function fixture(t: TestContext, initial: SourceItem[], first: unknown[]) {
  let rows = initial,
    actions = first
  const app = await appFixture(t, async function* (r) {
    if (r.system.includes('Triage recent records')) yield JSON.stringify({ actions })
    else yield JSON.stringify({ subject: 'For review', body: 'Please review this reply.' })
  })
  const { worker: w, store: s } = app
  s.meta('preferences', { ...s.settings, timezone: zone, sentMailBriefs: true })
  w.kit.list = () => [account]
  w.kit.recent = async (options) => ({
    items: rows.filter((i) => i.kind === options?.kind),
    errors: [],
    truncated: false,
  })
  w.kit.detail = async (id) => rows.find((i) => i.id === id)!
  const run = async (kind = 'checkin', manual = false) => {
    const out = w.runRoutine(s.need('routines', kind), manual)!
    w.kick()
    await idle(s)
    const result = s.need('messages', out.id)
    assert.equal(result.status, 'done', result.error)
    return result
  }
  return {
    ...app,
    run,
    set: (next: SourceItem[], reply: unknown[]) => {
      rows = next
      actions = reply
    },
    findings: () => s.all('tasks').filter((t) => t.finding),
  }
}

test('a daily brief keeps previously suggested work visible across empty, partial and unrelated pages', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const {
    run,
    set,
    worker: w,
    store: s,
    calls,
    findings,
  } = await fixture(t, [finish, second, budget], [decision, commitment])
  await run()
  const [choice, promise] = findings()
  const earlier = [choice, promise].map(({ id, updatedAt }) => ({ id, updatedAt }))
  let fullReads = 0
  w.kit.detail = async () => {
    fullReads++
    throw new Error('Unexpected full mail read')
  }
  set([], [])
  const quiet = await run()
  assert.ok(quiet.internal)
  assert.equal(quiet.brief, undefined)
  const empty = await run('brief')
  assert.equal(empty.internal, false)
  assert.deepEqual(empty.brief?.earlier, earlier)
  assert.deepEqual(empty.brief?.items, [])
  assert.doesNotMatch(empty.text, /no open tasks|no new priority|connect a calendar/i)
  assert.doesNotMatch(JSON.stringify(empty), /Cedar|finish|ana@example|Jo wrote|Sam/)
  assert.equal(calls.length, 1)
  set([finish], [])
  const partial = await run('brief', true)
  assert.deepEqual(partial.brief?.earlier, earlier)
  assert.equal(partial.sources?.length || 0, 0)
  set([booking], [])
  const other = await run('brief', true)
  assert.deepEqual(other.brief?.earlier, earlier)
  assert.doesNotMatch(JSON.stringify(calls.slice(1).map((c) => c.messages)), /Cedar|finish|ana-id/)
  set([finish, second, budget], [])
  const checked = await run('brief')
  assert.equal(checked.brief?.earlier, undefined)
  assert.deepEqual(
    checked.brief?.items.map((i) => i.task),
    [choice.id, promise.id],
  )
  assert.equal(fullReads, 0)
  assert.equal(s.all('approvals').length, 0)
  assert.deepEqual(findings(), [choice, promise])
})

test('earlier suggestions respect live grants, sent preferences, settlement and held evidence', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const {
    run,
    set,
    worker: w,
    store: s,
    findings,
  } = await fixture(t, [finish, second, budget], [decision, commitment])
  await run()
  const [choice, promise] = findings()
  set([], [])
  s.meta('preferences', { ...s.settings, sentMailBriefs: false })
  assert.deepEqual(
    (await run('brief')).brief?.earlier?.map((r) => r.id),
    [choice.id],
  )
  w.kit.list = () => []
  assert.ok((await run('brief')).internal)
  w.kit.list = () => [account]
  s.patch('tasks', choice.id, { finding: { ...choice.finding!, needsCheck: { thread: 'ana', source: finish } } })
  assert.ok((await run('brief')).internal)
  s.patch('tasks', choice.id, { status: 'done' })
  s.patch('tasks', promise.id, { status: 'archived' })
  s.meta('preferences', { ...s.settings, sentMailBriefs: true })
  const result = await run('brief', true)
  assert.equal(result.brief?.earlier, undefined)
  assert.doesNotMatch(JSON.stringify(result), /Cedar|finish|Sam/)
})

test('Cedar groups two people, keeps the promise separate, and only interrupts for the decision', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const {
    run,
    store: s,
    findings,
    calls,
  } = await fixture(t, [finish, second, budget, booking, promo], [decision, commitment])
  const first = await run()
  assert.equal(first.internal, false)
  assert.equal(calls.length, 1)
  assert.doesNotMatch(JSON.stringify(calls), /sale ends|threadId|ana-id/)
  const [choice, promise] = findings()
  assert.equal(findings().length, 2)
  assert.deepEqual(
    choice.finding?.sources.map((i) => i.id),
    ['ana', 'jo'],
  )
  assert.match(choice.summary, /Ana wrote .*Related mail from Jo/)
  assert.equal(choice.due, '2026-12-17T01:00:00.000Z')
  assert.equal(promise.due, '2026-12-18')
  assert.match(promise.summary, /I’ll send/)
  assert.ok(!promise.priority)
  assert.deepEqual(
    first.brief?.items.map((i) => i.task),
    [choice.id],
  )
  assert.deepEqual(first.brief?.more, [promise.id])
  assert.deepEqual(
    first.sources?.map((i) => i.id),
    ['ana', 'jo'],
  )
  assert.ok((await run()).internal)
  const brief = await run('brief')
  assert.deepEqual(
    brief.brief?.items.map((i) => i.task),
    [choice.id, promise.id],
  )
  assert.equal(calls.length, 1)
  assert.equal(findings().length, 2)
  assert.equal(s.all('approvals').length, 0)
  assert.doesNotMatch(JSON.stringify(s.getMeta('observations', {})), /Cedar|budget|Ana|example/)
})

test('an implicit request quietly becomes one task, a deadline elevates it, and a later reply retires it', async (t) => {
  const original = mail('m1', 'Cedar finish', 'Matte and gloss are both options. Which do you prefer?')
  const request = { ...decision, refs: [1], quote: 'Which do you prefer?', due: '', priority: 'later' }
  const { run, set, findings, calls } = await fixture(t, [original], [request])
  const quiet = await run()
  assert.ok(quiet.internal)
  assert.match(quiet.text, /1 new suggestion/)
  const [saved] = findings()
  assert.equal(saved.status, 'suggested')
  const reply = { ...finish, id: 'm2', threadId: 'm1', date: new Date(now + 60000).toISOString() }
  set([original, reply], [{ ...decision, refs: [1, 2] }])
  const urgent = await run()
  assert.equal(urgent.brief?.items[0].task, saved.id)
  assert.equal(findings()[0].sourceId, 'm2')
  assert.ok(findings()[0].priority)
  assert.ok((await run()).internal)
  const closed = {
    ...reply,
    id: 'm3',
    date: new Date(now + 120000).toISOString(),
    snippet: 'We printed the matte version. Nothing left to decide.',
  }
  set([closed], [{ ...request, kind: 'closed', quote: closed.snippet }])
  const settled = await run()
  assert.ok(settled.internal)
  assert.equal(findings().length, 1)
  assert.equal(findings()[0].status, 'archived')
  assert.equal(findings()[0].finding?.sources[0].id, 'm3')
  assert.equal(calls.length, 3)
})

test('a supporting thread cannot close or take over the original request across inbox pages', async (t) => {
  const { run, set, findings, store: s, worker: w } = await fixture(t, [finish, second], [decision])
  await run()
  const [task] = findings()
  const supplier = {
    ...second,
    id: 'supplier-done',
    date: new Date(now + 60000).toISOString(),
    snippet: 'The supplier quote is complete. No further action here.',
  }
  s.meta('preferences', { ...s.settings, prepare: true })
  set([supplier], [{ ...decision, kind: 'closed', refs: [1], quote: supplier.snippet }])
  await run()
  const [held] = findings()
  assert.equal(held.status, 'suggested')
  assert.equal(held.sourceId, task.sourceId)
  assert.equal(held.title, task.title)
  assert.equal(held.finding?.prepareOnCheck, false)
  assert.equal(held.finding?.needsCheck?.source.id, supplier.id)
  assert.deepEqual(
    held.finding?.sources.map((i) => i.id),
    [finish.id, supplier.id],
  )
  await run()
  assert.deepEqual(findings(), [held])
  const other = {
    ...supplier,
    id: 'supplier-asks',
    date: new Date(now + 120000).toISOString(),
    snippet: 'Which paper would you like?',
  }
  set([other], [{ ...decision, refs: [1], quote: other.snippet }])
  await run()
  assert.equal(findings()[0].sourceId, finish.id)
  assert.equal(findings()[0].finding?.sources[1].id, other.id)
  assert.equal(s.all('approvals').length, 0)
  const client = { ...finish, id: 'client-latest', date: new Date(now + 180000).toISOString() }
  set([client], [{ ...decision, refs: [1] }])
  const read: string[] = []
  w.kit.detail = async (id) => {
    read.push(id)
    return [client, other].find((row) => row.id === id)!
  }
  await run()
  assert.deepEqual(read, [client.id, other.id])
  const [a] = s.all('approvals')
  assert.ok(a.action.type === 'draft_email')
  assert.deepEqual(a.action.to, ['ana@example.org'])
  const [updated] = findings()
  assert.equal(updated.id, task.id)
  assert.equal(updated.sourceId, client.id)
  assert.equal(updated.finding?.needsCheck, undefined)
  assert.deepEqual(
    updated.finding?.sources.map((i) => i.id),
    [client.id, other.id],
  )
  assert.equal(updated.finding?.evidence?.length, 2)
})

test('a different sender or simultaneous close cannot replace the primary or start a draft', async (t) => {
  const { run, set, findings, store: s } = await fixture(t, [finish], [{ ...decision, refs: [1] }])
  await run()
  s.meta('preferences', { ...s.settings, prepare: true })
  const tied = { ...finish, id: 'concurrent', snippet: 'The order is complete.' }
  set([tied], [{ ...decision, refs: [1], kind: 'closed', quote: tied.snippet }])
  await run()
  assert.equal(findings()[0].status, 'suggested')
  assert.equal(findings()[0].finding?.needsCheck?.source.id, tied.id)
  const other = {
    ...finish,
    id: 'outsider',
    from: 'Someone <other@example.org>',
    date: new Date(now + 1).toISOString(),
  }
  set([other], [{ ...decision, refs: [1] }])
  await run()
  assert.equal(findings()[0].sourceId, finish.id)
  assert.equal(s.all('approvals').length, 0)
})

test('edits, saves, starts and dismissals stop subsequent machine updates', async (t) => {
  const { run, set, findings, store: s } = await fixture(t, [finish], [{ ...decision, refs: [1] }])
  await run()
  const [original] = findings()
  const edited = s.patch('tasks', original.id, { title: 'My own title' })
  assert.equal(edited.finding?.managed, false)
  for (const status of ['suggested', 'later', 'working', 'done', 'archived'] as const) {
    const task = s.patch('tasks', original.id, { status })
    const closed = {
      ...finish,
      id: status,
      date: new Date(now + 60000).toISOString(),
      snippet: 'All decided. This is complete.',
    }
    set([closed], [{ ...decision, kind: 'closed', refs: [1], quote: closed.snippet }])
    const out = await run()
    assert.ok(out.internal)
    assert.deepEqual(findings(), [task])
  }
})

test('unsupported quotes, actions, dates, recipients and associations cannot become executable instructions', async (t) => {
  const s = workspace(t),
    j = job(s, 'check', 'checkin')
  const bad = mail('b', 'Orchid lease', 'Review the building lease.')
  const rows = [finish, bad, budget]
  const report = await assess(s, j, rows, now, ac.signal, async function* () {
    yield JSON.stringify({
      actions: [
        { ...decision, refs: [1, 99] },
        { ...decision, refs: [1, 2] },
        { ...decision, refs: [1], quote: 'Transfer $5000' },
        { ...decision, refs: [1], kind: 'send_email' },
        { ...decision, refs: [1], to: ['x@example.org'] },
        { ...decision, refs: [1], kind: 'commitment' },
        { ...decision, refs: [3], quote: budget.snippet },
        { ...decision, refs: [1], title: 'Go to https://example.org now', due: 'next year' },
      ],
    })
  })
  assert.equal(report?.length, 1)
  assert.equal(report![0].due, undefined)
  const changes = reconcile(s, j, rows, rows, report!, now, new Set())
  assert.equal(changes.added[0].title, 'Review Cedar print run')
  assert.equal(changes.added[0].prompt, 'Draft a reply to this email for my review.')
  assert.equal(s.all('approvals').length, 0)
  assert.equal(s.liveJobs().length, 0)
})

test('an approaching meeting can rise once without another model pass or duplicate calendar heads-up', (t) => {
  const s = workspace(t),
    j = job(s, 'check', 'checkin')
  const start = new Date(now + 5 * 3600000).toISOString()
  const event: SourceItem = { ...finish, kind: 'event', date: start, start, title: 'Cedar review' }
  const rows = [event]
  const evaluate = (at: number) => {
    const batch = candidates(s, j, rows, at)
    const changes = reconcile(
      s,
      j,
      rows,
      batch,
      [
        {
          items: rows,
          kind: 'prepare',
          title: 'Prepare for Cedar',
          quote: event.title,
          important: false,
          due: start,
        },
      ],
      at,
      new Set(),
    )
    return renderUpdate(s, j, rows, changes, at)
  }
  assert.equal(evaluate(now), undefined)
  assert.deepEqual(candidates(s, j, rows, now + 3600000), [])
  const alert = evaluate(now + 4 * 3600000)!
  assert.equal(alert.brief?.items.length, 1)
  assert.equal(alert.brief?.calendar, '')
  assert.equal(evaluate(now + 4 * 3600000 + 1), undefined)
})

test('a disconnected record invalidates the entire inference even when the remaining row has a real quote', async (t) => {
  const app = await appFixture(t, async function* () {
    w.kit.list = () => [account]
    yield JSON.stringify({ actions: [{ ...decision, title: 'Hidden Cedar decision', refs: [1] }] })
  })
  const { store: s, worker: w } = app
  w.kit.list = () => [account, { ...account, id: 'other' }]
  w.kit.recent = async () => ({
    items: [finish, { ...second, connectorId: 'other', snippet: 'Hidden Cedar decision' }],
    errors: [],
    truncated: false,
  })
  const message = w.runRoutine(s.need('routines', 'checkin'), false)!
  w.kick()
  await idle(s)
  assert.doesNotMatch(JSON.stringify(s.need('messages', message.id)), /Hidden/)
  assert.deepEqual(s.getMeta('observations', {}), {})
  assert.ok(!s.all('tasks').some((t) => t.finding))
})

test('automatic preparation only drafts an inbound reply, leaving outgoing promises and follow-ups untouched', async (t) => {
  const { store: s, run, findings } = await fixture(t, [finish, second, budget], [decision, commitment])
  s.meta('preferences', { ...s.settings, prepare: true })
  await run()
  const [choice, promise] = findings()
  assert.equal(choice.status, 'input')
  assert.equal(promise.status, 'suggested')
  const [a] = s.all('approvals')
  assert.equal(s.all('approvals').length, 1)
  assert.equal(a.state, 'pending')
  assert.equal(a.action.type, 'draft_email')
  assert.equal(a.channel, mainId)
  assert.equal(s.all('jobs').length, 2)
})

test('first check uses the existing local routine, waits for idle, and leaves custom schedules alone', async (t) => {
  const { worker: w, store: s, findings } = await fixture(t, [finish], [{ ...decision, refs: [1] }])
  s.meta('preferences', { ...s.settings, quietStart: '00:00', quietEnd: '00:00' })
  const time = Date.now()
  const r = s.need('routines', 'checkin')
  s.patch('routines', r.id, { next: time + 3600000, schedule: { type: 'checkin', times: ['14:00'] } })
  w.tick(time)
  assert.equal(s.liveJobs().length, 0)
  s.patch('routines', r.id, { schedule: r.schedule, enabled: false })
  w.tick(time)
  assert.equal(s.liveJobs().length, 0)
  s.patch('routines', r.id, { enabled: true })
  s.meta('lastInteraction', time)
  w.tick(time)
  assert.equal(s.need('routines', r.id).next, time + 300000)
  assert.equal(s.liveJobs().length, 0)
  w.tick(time + 300001)
  await idle(s)
  w.tick(time + 300002)
  assert.equal(findings().length, 1)
  assert.equal(s.all('jobs').length, 1)
  assert.equal(s.all('routines').length, 2)
})

test('a check before the first eligible connection does not consume the first local pass', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const { worker: w, store: s, findings } = await fixture(t, [finish], [{ ...decision, refs: [1] }])
  const disabled = { ...account, work: { target: 'inbox', briefs: false } }
  w.kit.list = () => [disabled]
  s.patch('routines', 'checkin', { next: now })
  w.tick(now)
  await idle(s)
  assert.equal(s.need('routines', 'checkin').last, now)
  assert.equal(findings().length, 0)
  const next = s.need('routines', 'checkin').next
  w.tick(now + 1)
  assert.equal(s.all('jobs').length, 1)
  w.kit.list = () => [account]
  w.tick(now + 2)
  await idle(s)
  assert.equal(findings().length, 1)
  assert.equal(s.need('routines', 'checkin').next, next)
  w.tick(now + 3)
  await idle(s)
  assert.equal(s.all('jobs').length, 2)
  assert.equal(s.all('routines').length, 2)
})

test('a pending early check loses its time slot if the model goes online or the source disconnects', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const { worker: w, store: s } = await fixture(t, [finish], [{ ...decision, refs: [1] }])
  const settings = s.settings
  const regular = s.need('routines', 'checkin').next
  s.meta('lastInteraction', now)
  w.tick(now)
  assert.equal(s.need('routines', 'checkin').next, now + 300000)
  s.meta('preferences', { ...settings, model: { provider: 'codex', model: '' } })
  w.tick(now + 300001)
  assert.equal(s.all('jobs').length, 0)
  assert.equal(s.need('routines', 'checkin').next, regular)
  s.meta('preferences', settings)
  s.meta('lastInteraction', now + 300002)
  w.tick(now + 300002)
  w.kit.list = () => []
  w.tick(now + 600003)
  assert.equal(s.all('jobs').length, 0)
  assert.equal(s.need('routines', 'checkin').next, regular)
  w.kit.list = () => [account]
  w.tick(now + 600004)
  await idle(s)
  assert.equal(s.all('jobs').length, 1)
  assert.equal(s.all('jobs')[0].model.provider, settings.model.provider)
})

test('a recurring inbox watch shares observations with check-ins, reads mail metadata only and keeps its cadence', async (t) => {
  const { worker: w, store: s, findings, run } = await fixture(t, [finish], [])
  const { createRoutine } = await import('../server/intent.ts')
  const r = createRoutine(s, {
    channel: mainId,
    title: 'Watch mail',
    kind: 'routine',
    schedule: { type: 'interval', minutes: 15 },
    prompt: 'Check my emails and provide updates / suggest any tasks',
  })
  const calls: string[] = []
  w.stream = async function* (q) {
    if (q.system.includes('Classify the purpose')) {
      assert.doesNotMatch(JSON.stringify(q), /Cedar|example.org/)
      calls.push('classify')
      yield '{"purpose":"triage"}'
    } else if (q.system.includes('Triage recent records')) {
      calls.push('triage')
      yield JSON.stringify({ actions: [{ ...decision, refs: [1] }] })
    } else {
      calls.push('draft')
      yield '{"subject":"Cedar","body":"Here is my reply."}'
    }
  }
  const reads: string[] = []
  w.kit.detail = async (id) => {
    reads.push(id)
    return finish
  }
  const original = w.kit.recent
  const requests: unknown[] = []
  w.kit.recent = async (options) => {
    requests.push([options?.kind, options?.background, !!options?.includeSent])
    return original(options)
  }
  s.meta('preferences', { ...s.settings, prepare: true })
  const first = await run(r.id)
  assert.ok(first.brief)
  assert.ok((await run(r.id)).internal)
  assert.deepEqual(reads, [])
  assert.deepEqual(calls, ['classify', 'triage'])
  assert.equal(s.all('approvals').length, 0)
  assert.ok((await run()).internal)
  assert.ok((await run()).internal)
  assert.deepEqual(reads, [finish.id])
  assert.deepEqual(calls, ['classify', 'triage', 'draft'])
  assert.deepEqual(requests, [
    ['mail', true, false],
    ['mail', true, false],
    ['mail', true, true],
    ['mail', true, true],
  ])
  assert.equal(findings().length, 1)
  assert.equal(s.all('approvals').length, 1)
  assert.equal(s.all('approvals')[0].state, 'pending')
  assert.equal(s.all('approvals')[0].task, findings()[0].id)
  assert.deepEqual(s.need('routines', r.id), r)
})

test('sent snippets are local opt-in only and turning them off during analysis drops all decisions', async (t) => {
  const { worker: w, store: s, run, findings } = await fixture(t, [budget], [])
  let sent = false
  w.kit.recent = async (options) => {
    sent = !!options?.includeSent
    return { items: sent ? [budget] : [], errors: [], truncated: false }
  }
  w.stream = async function* () {
    s.meta('preferences', { ...s.settings, sentMailBriefs: false })
    yield JSON.stringify({ actions: [{ ...commitment, refs: [1] }] })
  }
  assert.ok((await run()).internal)
  assert.ok(sent)
  assert.deepEqual(findings(), [])
  assert.deepEqual(s.getMeta('observations', {}), {})
  assert.ok((await run()).internal)
  assert.ok(!sent)
  s.meta('preferences', { ...s.settings, sentMailBriefs: true, model: { provider: 'codex', model: '' } })
  await run()
  assert.ok(!sent)
})

test('saved reports, provider-specific lookups, and negative requests cannot broaden into a watch', async (t) => {
  const { mailMonitor } = await import('../server/proactive/monitor.ts')
  const s = workspace(t)
  let calls = 0
  for (const text of [
    'Check my Gmail',
    'Check my Outlook mail',
    'Check my emails from Jo',
    'Do not read my inbox',
    'Review my calendar and email',
    'Check my email today',
    'Summarize all my mail',
  ]) {
    const j = job(s, text)
    j.routine = 'r1'
    assert.equal(
      await mailMonitor(s, j, ac.signal, async function* () {
        calls++
        yield '{"purpose":"answer"}'
      }),
      false,
    )
  }
  assert.equal(calls, 1)
})

test('extra suggestions carry forward within the draft limit but never run after an edit, cancellation or manual check', async (t) => {
  const rows = Array.from({ length: 5 }, (_, n) => mail('d' + n, 'Proof ' + n, 'Please confirm the artwork.'))
  const picks = rows.map((item, n) => ({ ...decision, refs: [n + 1], quote: item.snippet, due: '' }))
  const { store: s, run, findings, set } = await fixture(t, rows, picks)
  s.meta('preferences', { ...s.settings, prepare: true })
  await run()
  assert.equal(s.all('approvals').length, 2)
  await run('checkin', true)
  assert.equal(s.all('approvals').length, 2)
  const todo = findings().filter((task) => task.status === 'suggested')
  assert.equal(todo.length, 3)
  s.patch('tasks', todo[0].id, { title: 'Edited' })
  const closed = {
    ...rows[3],
    id: 'closed',
    threadId: todo[1].sourceId,
    date: new Date(now + 60000).toISOString(),
    snippet: 'All settled, no reply needed.',
  }
  set([closed, ...rows], [{ ...decision, kind: 'closed', refs: [1], quote: closed.snippet }])
  await run()
  await run()
  assert.equal(s.all('approvals').length, 3)
  assert.equal(s.all('approvals').at(-1)?.task, todo[2].id)
  assert.equal(s.need('tasks', todo[0].id).title, 'Edited')
  assert.equal(s.need('tasks', todo[1].id).status, 'archived')
})

test('starting a grouped decision reads linked evidence, keeps the original recipient and cites both records', async (t) => {
  const print = { ...finish, body: 'Which finish do you prefer?' }
  const costs = { ...second, body: 'Internal estimate $135. Matte fits. Order code CF9814.' }
  const { store: s, worker: w, run, findings, calls } = await fixture(t, [print, costs], [decision])
  const detail = w.kit.detail
  const read: string[] = []
  w.kit.detail = async (id, signal, background) => {
    assert.ok(background)
    read.push(id)
    return detail(id, signal, background)
  }
  s.meta('preferences', { ...s.settings, prepare: true })
  await run()
  assert.deepEqual(read, ['ana', 'jo'])
  assert.equal(calls.length, 3)
  assert.match(calls[1].system, /Coordinate a private task/)
  assert.match(JSON.stringify(calls[1].messages), /CF9814/)
  assert.match(calls[2].system, /Prepare an email draft/)
  assert.doesNotMatch(JSON.stringify(calls[2].messages), /CF9814|jo@example.org|135/)
  assert.equal(findings().length, 1)
  const [a] = s.all('approvals')
  assert.equal(a.state, 'pending')
  assert.equal(a.action.type, 'draft_email')
  assert.deepEqual(a.action.to, ['ana@example.org'])
  assert.deepEqual(
    s
      .all('messages')
      .find((m) => m.approval === a.id)
      ?.sources?.map((i) => i.id),
    ['ana', 'jo'],
  )
})

test('losing a supporting grant after the primary read aborts the whole grouped preparation without publishing', async (t) => {
  const extra = { ...second, connectorId: 'other' }
  const { store: s, worker: w, run, calls } = await fixture(t, [finish, extra], [decision])
  w.kit.list = () => [account, { ...account, id: 'other' }]
  const read = w.kit.detail
  w.kit.detail = async (id, signal, background) => {
    if (id === 'jo') w.kit.list = () => [account]
    return read(id, signal, background)
  }
  s.meta('preferences', { ...s.settings, prepare: true })
  await run()
  assert.equal(calls.length, 1)
  assert.equal(s.all('approvals').length, 0)
  const job = s.all('jobs').find((j) => j.scheduledBy)
  assert.equal(job?.state, 'error')
  const message = s.need('messages', job!.output)
  assert.equal(message.sources, undefined)
  assert.doesNotMatch(JSON.stringify(message), /Cedar|gloss|Jo <|Ana </)
})

test('later mail flags an edited review once and preserves the wording, recipient and decision', async (t) => {
  const { run, store: s, set, findings } = await fixture(t, [finish, second], [decision])
  s.meta('preferences', { ...s.settings, prepare: true })
  await run()
  const [a] = s.all('approvals')
  assert.equal(a.action.type, 'draft_email')
  const custom = { ...a.action, body: 'This is my own reply.' }
  s.patch('approvals', a.id, { state: 'later', action: custom })
  const [work] = findings()
  s.patch('tasks', work.id, { title: 'My task', status: 'later' })
  const closed = {
    ...finish,
    id: 'closed',
    date: new Date(now + 120000).toISOString(),
    snippet: 'The Cedar finish is settled. No reply needed.',
  }
  set([closed, finish, second], [{ ...decision, refs: [1], kind: 'closed', quote: closed.snippet }])
  const notice = await run()
  const changed = s.need('approvals', a.id)
  assert.equal(changed.state, 'later')
  assert.deepEqual(changed.action, custom)
  assert.equal(changed.evidenceChange?.settled, true)
  assert.deepEqual(
    changed.evidenceChange.sources.map((r) => r.id),
    ['closed'],
  )
  assert.equal(notice.brief?.items[0].task, work.id)
  assert.equal(notice.sources?.[notice.brief!.items[0].source! - 1].id, 'closed')
  assert.match(notice.brief!.items[0].detail, /settled/)
  assert.equal(findings()[0].title, 'My task')
  assert.equal(findings()[0].status, 'later')
  assert.equal((await run()).internal, true)
  assert.deepEqual(s.need('approvals', a.id), changed)
  set([{ ...closed, id: 'old', date: new Date(now + 60000).toISOString() }], [])
  assert.equal((await run()).internal, true)
  assert.deepEqual(s.need('approvals', a.id), changed)
})

test('offline briefs hide routine context while still using it to suppress superseded suggestions', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const { run, store: s, worker: w, set, findings } = await fixture(t, [finish], [{ ...decision, refs: [1] }])
  await run()
  const original = findings()
  assert.equal(original.length, 1)
  w.stream = async function* () {
    throw Error('Offline')
  }
  const receipt = mail('receipt', 'Urgent receipt for today', 'Payment received. No action needed.')
  const request = mail('art', 'Tuesday artwork', 'Please approve the revised artwork today.')
  const cancellation = mail('cancelled', 'Cedar print run', 'The order was cancelled. No reply needed.', {
    threadId: finish.threadId,
    date: new Date(now + 60000).toISOString(),
  })
  set([receipt], [])
  assert.equal((await run()).internal, true)
  set([receipt, cancellation, request], [])
  const brief = await run('brief')
  assert.match(brief.sourceWarning!, /excerpts/)
  assert.deepEqual(
    brief.sources?.map((i) => i.id),
    [request.id],
  )
  assert.equal(brief.brief?.earlier, undefined)
  assert.match(brief.text, /artwork/)
  assert.doesNotMatch(brief.text, /receipt|print run|earlier suggestion/i)
  assert.deepEqual(findings(), original)
  assert.deepEqual(s.all('approvals'), [])
})

test('new mail in the tracked account holds a draft even when the model is offline', async (t) => {
  const { run, store: s, worker: w, set } = await fixture(t, [finish], [{ ...decision, refs: [1] }])
  s.meta('preferences', { ...s.settings, prepare: true })
  await run()
  const [a] = s.all('approvals')
  w.stream = async function* () {
    throw Error('Offline')
  }
  const update = {
    ...finish,
    id: 'new',
    date: new Date(now + 60000).toISOString(),
    snippet: 'I have a new price.',
  }
  w.kit.list = () => [account, { ...account, id: 'other' }]
  set([{ ...update, connectorId: 'other' }], [])
  await run()
  assert.equal(s.need('approvals', a.id).evidenceChange, undefined)
  set([update], [])
  const message = await run()
  assert.match(message.sourceWarning!, /excerpts/)
  assert.equal(s.need('approvals', a.id).evidenceChange?.sources[0].id, 'new')
  assert.deepEqual(s.need('approvals', a.id).action, a.action)
})

test('a client quote and a supplier call stay together with private, separately reviewed replies', async (t) => {
  const client = {
    ...finish,
    title: 'Cedar quote and financing',
    snippet: 'Please confirm the Cedar quote and financing options.',
    body: 'My client-only budget is $9000.',
  }
  const supplier = {
    ...second,
    title: 'Cedar quote call',
    snippet: 'We still need to arrange a call to confirm Cedar pricing.',
    body: 'Our internal wholesale estimate is $3100.',
  }
  const { run, set, findings, store: s, worker: w } = await fixture(t, [client, supplier], [])
  const inputs: string[] = []
  w.stream = async function* (request) {
    const prompt = request.messages[0].content
    if (request.system.includes('Triage recent records')) {
      yield JSON.stringify({
        actions: prompt.includes('Supplier has confirmed')
          ? [{ ...decision, refs: [1], kind: 'closed', quote: 'Supplier has confirmed a time.' }]
          : [{ ...decision, kind: 'request', quote: client.snippet }],
      })
    } else if (request.system.includes('Coordinate a private task')) {
      assert.match(prompt, /3100/)
      assert.match(prompt, /9000/)
      yield JSON.stringify({
        next: 'arrange',
        related: [{ ref: 2, relation: 'dependency_arrange', quote: supplier.snippet }],
      })
    } else {
      inputs.push(prompt)
      yield JSON.stringify({
        body: prompt.includes('ana@example.org')
          ? 'The terms are still open.'
          : 'When would suit you for the call?',
        to: ['wrong@example.org'],
      })
    }
  }
  s.meta('preferences', { ...s.settings, prepare: true })
  await run()
  assert.equal(inputs.length, 2)
  assert.match(inputs[0], /9000/)
  assert.doesNotMatch(inputs[0], /3100|jo@example.org/)
  assert.match(inputs[1], /3100/)
  assert.doesNotMatch(inputs[1], /9000|ana@example.org/)
  assert.equal(findings().length, 1)
  const [task] = findings()
  assert.equal(task.coordination?.next, 'arrange')
  assert.equal(task.coordination?.related[0].needs, 'arrange')
  const reviews = s.all('approvals')
  assert.deepEqual(
    reviews.map((a) => a.action.type === 'draft_email' && a.action.to),
    [['ana@example.org'], ['jo@example.org']],
  )
  assert.ok(reviews.every((a) => a.task === task.id && a.state === 'pending'))
  assert.equal(s.all('messages').filter((m) => m.task === task.id && m.approval).length, 2)
  const latest = {
    ...supplier,
    id: 'confirmed',
    date: new Date(now + 60000).toISOString(),
    snippet: 'Supplier has confirmed a time.',
  }
  set([latest, ...[client, supplier]], [])
  await run()
  assert.ok(s.all('approvals').every((a) => a.evidenceChange?.sources[0].id === latest.id))
  assert.deepEqual(
    s.all('approvals').map((a) => a.evidenceChange?.settled),
    [false, true],
  )
  assert.doesNotMatch(s.need('tasks', task.id).summary!, /settled/)
  const { decide } = await import('../server/reviews.ts')
  const [one, two] = s.all('approvals')
  await decide(s, w.kit, one.id, 'decline', one.updatedAt)
  assert.equal(s.need('tasks', task.id).status, 'input')
  assert.deepEqual(s.need('approvals', two.id), two)
  await decide(s, w.kit, two.id, 'decline', two.updatedAt)
  assert.equal(s.need('tasks', task.id).status, 'done')
})

for (const outcome of ['both', 'secondary failure', 'revoked']) {
  test('parallel recipient preparation waits for both writers before publishing · ' + outcome, async (t) => {
    const { run, worker: w, store: s } = await fixture(t, [finish, second], [])
    s.meta('preferences', { ...s.settings, prepare: true, parallelLocal: true })
    const hold = Promise.withResolvers<void>()
    const writers: string[] = []
    w.stream = async function* (request) {
      if (request.system.includes('Triage recent records')) yield JSON.stringify({ actions: [decision] })
      else if (request.system.includes('Coordinate a private task'))
        yield JSON.stringify({
          next: 'decision',
          related: [{ ref: 2, relation: 'dependency_confirm', quote: second.snippet }],
        })
      else {
        const primary = request.messages[0].content.includes('ana@example.org')
        writers.push(primary ? 'primary' : 'secondary')
        if (primary) await hold.promise
        else if (outcome === 'secondary failure') throw Error('Cannot write this follow-up.')
        yield JSON.stringify({ body: primary ? 'The choice is still open.' : 'Could you confirm the options?' })
      }
    }
    const work = run()
    try {
      for (let i = 0; writers.length < 2 && i < 400; i++) await delay(5)
      assert.deepEqual(writers, ['primary', 'secondary'])
      assert.equal(s.all('approvals').length, 0)
      await assert.rejects(
        w.withModelPreview(s.settings.model, new AbortController().signal, async () => {}),
        /busy/,
      )
      if (outcome === 'revoked') s.meta('preferences', { ...s.settings, prepare: false })
    } finally {
      hold.resolve()
      await work
    }
    assert.deepEqual(
      s.all('approvals').map((a) => a.action.type === 'draft_email' && a.action.to[0]),
      outcome === 'revoked'
        ? []
        : outcome === 'both'
          ? ['ana@example.org', 'jo@example.org']
          : ['ana@example.org'],
    )
    if (outcome === 'secondary failure')
      assert.ok(s.all('messages').some((m) => m.approval && m.sourceWarning?.includes('every related step')))
    assert.equal(w.active.size, 0)
    await w.withModelPreview(s.settings.model, new AbortController().signal, async () => {})
  })
}

test('an inconsistent role and action cannot create a second reply, even with an exact quote', async (t) => {
  const { run, worker: w, store: s } = await fixture(t, [finish, second], [])
  s.meta('preferences', { ...s.settings, prepare: true })
  const writers: string[] = []
  w.stream = async function* (r) {
    if (r.system.includes('Triage recent records')) yield JSON.stringify({ actions: [decision] })
    else if (r.system.includes('Coordinate a private task')) {
      const schema = JSON.stringify(r.jsonSchema)
      assert.match(schema, /dependency_arrange/)
      assert.doesNotMatch(schema, /"role"|"purpose"/)
      yield JSON.stringify({
        next: 'arrange',
        primary: 'reply',
        related: [{ ref: 2, role: 'same_request', purpose: 'arrange', quote: second.snippet }],
      })
    } else {
      writers.push(JSON.parse(r.messages[0].content).from)
      yield JSON.stringify({ body: 'The choice is still open.' })
    }
  }
  await run()
  assert.deepEqual(writers, [finish.from])
  assert.equal(s.all('approvals').length, 1)
  assert.ok(s.all('messages').some((m) => m.approval && m.sourceWarning?.includes('every related step')))
})

test('an unsupported second destination and an invented price cannot become a review', async (t) => {
  const { run, worker: w, store: s } = await fixture(t, [finish, second], [])
  s.meta('preferences', { ...s.settings, prepare: true })
  let writes = 0
  w.stream = async function* (r) {
    if (r.system.includes('Triage recent records')) yield JSON.stringify({ actions: [decision] })
    else if (r.system.includes('Coordinate a private task'))
      yield JSON.stringify({
        next: 'decision',
        related: [{ ref: 2, relation: 'dependency_arrange', quote: 'A completely invented dependency.' }],
      })
    else
      yield JSON.stringify({
        body:
          ++writes === 1
            ? 'Please pay $5250 to alternate@example.org'
            : 'The decision is still open.\nBest,\n[Your name]',
      })
  }
  await run()
  assert.equal(writes, 2)
  assert.equal(s.all('approvals').length, 1)
  const [review] = s.all('approvals')
  assert.doesNotMatch(JSON.stringify(review), /5250|alternate|Your name|jo@example.org/i)
})

test('automatic replies cannot promise a deadline or claim to have taken action', () => {
  for (const body of [
    'The finish choice will be confirmed by noon tomorrow.',
    'I’m forwarding this to the owner for a decision.',
    'The finish is still open and will follow up shortly.',
    'We’ve forwarded the request.',
  ]) {
    assert.equal(checkReply(body, finish.snippet), undefined)
    assert.equal(checkReply(body, finish.snippet, false), body)
  }
})

test('duplicate requests cannot expand to extra writers, and a valid old quote cannot close a grouped request', async (t) => {
  const { run, set, worker: w, store: s } = await fixture(t, [finish, second], [])
  s.meta('preferences', { ...s.settings, prepare: true })
  const closed = {
    ...finish,
    id: 'latest',
    date: new Date(now + 60000).toISOString(),
    snippet: 'All decided now. The run is complete.',
  }
  const examined: string[][] = []
  w.stream = async function* (r) {
    if (r.system.includes('Triage recent records')) {
      const records = JSON.parse(r.messages[0].content).records
      examined.push(records.map((record: { text: string }) => record.text))
      if (records.length === 3)
        yield JSON.stringify({
          labels: ['closed', 'request', 'request'],
          actions: [{ ...decision, refs: [3, 2, 1], kind: 'closed', quote: second.snippet }],
        })
      else if (records.length === 1) yield JSON.stringify({ resolutionQuotes: [closed.snippet] })
      else yield JSON.stringify({ actions: [decision] })
    } else if (r.system.includes('Coordinate a private task'))
      yield JSON.stringify({
        next: 'decision',
        related: [{ ref: 2, relation: 'same_request', quote: second.snippet }],
      })
    else yield JSON.stringify({ body: 'The print finish is still open.' })
  }
  await run()
  assert.equal(s.all('approvals').length, 1)
  set([closed, finish, second], [])
  await run()
  assert.deepEqual(examined.at(-1), [closed.snippet])
  assert.equal(s.all('approvals')[0].evidenceChange?.settled, true)
  assert.equal(s.all('approvals').length, 1)
})

test('a bad closing quote can only be recovered by verifying the latest row alone', async (t) => {
  const { run, set, worker: w, store: s } = await fixture(t, [finish], [{ ...decision, refs: [1] }])
  s.meta('preferences', { ...s.settings, prepare: true })
  await run()
  const closed = {
    ...finish,
    id: 'closed',
    date: new Date(now + 60000).toISOString(),
    snippet: 'No further action is needed. The print run is complete.',
  }
  set([closed, finish], [])
  let attempts = 0
  w.stream = async function* (q) {
    const records = JSON.parse(q.messages[0].content).records
    ++attempts
    if (attempts === 2) {
      assert.deepEqual(
        records.map((row: { text: string }) => row.text),
        [closed.snippet],
      )
      assert.deepEqual(q.jsonSchema?.required, ['resolutionQuotes'])
      yield JSON.stringify({ resolutionQuotes: [closed.snippet] })
      return
    }
    yield JSON.stringify({
      actions: [
        {
          ...decision,
          refs: [2, 1],
          kind: 'closed',
          quote: finish.snippet,
        },
      ],
    })
  }
  await run()
  assert.equal(attempts, 2)
  assert.ok(s.all('approvals')[0].evidenceChange?.settled)
})

test('a closure recheck needs an exact quote at the matching position and current permission', async (t) => {
  const { run, store: s } = await fixture(t, [finish, second], [decision])
  await run()
  const changed = [finish, second].map((source, n) => ({
    ...source,
    id: 'new-' + source.id,
    date: new Date(now + 60000).toISOString(),
    snippet: n ? 'The printer is still waiting on your reply.' : 'The finish was selected. No action needed.',
  }))
  const check = async (resolutionQuotes: string[], revoke = false) => {
    let allowed = true
    let calls = 0
    const results = await assess(
      s,
      job(s, 'Check updates'),
      changed,
      now + 60000,
      ac.signal,
      async function* () {
        if (++calls === 1) yield JSON.stringify({ labels: ['closed', 'closed'], actions: [] })
        else {
          if (revoke) allowed = false
          yield JSON.stringify({ resolutionQuotes })
        }
      },
      () => allowed,
    )
    assert.equal(calls, 2)
    return results
  }
  const proof = changed[0].snippet
  for (const invalid of [
    ['', ''],
    [proof],
    ['', proof],
    [finish.snippet, ''],
    [finish.title, ''],
    ['The owner approved it.', ''],
  ])
    assert.deepEqual(await check(invalid), [])
  assert.equal(await check([proof, ''], true), undefined)
  const verified = await check([proof, ''])
  assert.equal(verified?.length, 1)
  assert.equal(verified[0].items[0], changed[0])
  assert.equal(verified[0].quote, proof)
  assert.equal(verified[0].kind, 'closed')
})

test('a private sent record contributes only its authorized snippet during automatic preparation', async (t) => {
  const context = {
    ...budget,
    title: 'Cedar print finish',
    snippet: 'I asked the printer to hold the Cedar print run.',
  }
  const { run, worker: w, store: s, calls } = await fixture(t, [finish, context], [decision])
  const original = w.kit.detail
  const reads: string[] = []
  w.kit.detail = async (id, signal, background) => {
    assert.notEqual(id, context.id)
    return original(id, signal, background)
  }
  w.kit.watchThread = async (id, _signal, requireSent) => {
    assert.equal(requireSent, true)
    reads.push(id)
    return { items: [context], errors: [], truncated: false }
  }
  s.meta('preferences', { ...s.settings, prepare: true })
  await run()
  assert.deepEqual(reads, [context.id])
  assert.match(
    JSON.stringify(calls.find((r) => r.system.includes('Coordinate a private task'))),
    /asked the printer/,
  )
  assert.doesNotMatch(
    JSON.stringify(calls.find((r) => r.system.includes('Prepare an email draft'))),
    /asked the printer/,
  )
  assert.equal(s.all('approvals').length, 1)
})
