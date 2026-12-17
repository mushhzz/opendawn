import assert from 'node:assert/strict'
import test from 'node:test'
import { mainId } from '../shared/app.ts'
import type { Connector, SourceItem } from '../shared/connectors.ts'
import { changeFollowCheck } from '../server/quiet.ts'
import { entity } from '../server/store.ts'
import { Inbox } from '../server/inbox.ts'
import { enqueue, newTask } from '../server/intent.ts'
import { sourcesFor } from '../server/lookup.ts'
import { addChannel, appFixture, idle, job } from './harness.ts'
import { github, slack, notion, hubspot, workFixture } from './work-fixture.ts'

type Fixture = Awaited<ReturnType<typeof appFixture>>
const work: Connector = {
  kind: 'slack',
  name: 'Staff',
  id: 'private',
  createdAt: '2026-12-01',
  work: { target: 'staff', briefs: true },
  sources: ['chat'],
  actions: [],
}
const google: Connector = {
  kind: 'google',
  name: 'Sample',
  id: 'original',
  createdAt: '2026-12-01',
  google: { services: ['gmail'] },
  sources: ['mail'],
  actions: [],
}
const item: SourceItem = {
  kind: 'chat',
  connectorId: work.id,
  id: 'private-id',
  source: 'Staff',
  title: 'Urgent payroll review',
  snippet: 'Please reply today. Private number private-2114-key.',
  date: '2026-12-01',
}
const mail: SourceItem = {
  kind: 'mail',
  connectorId: google.id,
  id: 'message-id',
  source: 'Mail',
  title: 'Action required today',
  snippet: 'Please respond today. Private mailbox private-7726-key.',
  from: 'Kim <kim@example.org>',
  date: '2026-12-01',
  inInbox: true,
}
const hidden = /payroll|private-2114-key|private-7726-key|private-id|message-id|kim@example/i
function grants(app: Fixture) {
  const { store: s, worker: w } = app
  const folder = w.kit.list().find((c) => c.builtin === 'inbox')!
  const safe: SourceItem = {
    kind: 'file',
    connectorId: folder.id,
    id: 'unaffected',
    source: 'Inbox',
    title: 'Safe note',
    snippet: 'Urgent request today. Check back soon.',
    date: '2026-12-01',
  }
  let items = [item, mail, safe]
  let connector: Connector | undefined = { ...work }
  w.kit.list = () => [folder, google, ...(connector ? [connector] : [])]
  w.kit.recent = async (options) => ({
    items: items.filter((i) => i.kind === options?.kind),
    errors: [],
    truncated: false,
  })
  w.kit.search = async (_term, options) => w.kit.recent(options)
  w.kit.detail = async (id) => {
    const row = items.find((i) => i.id === id)
    assert.ok(row)
    return row
  }
  const inbox = new Inbox(s, w.kit)
  return {
    inbox,
    safe,
    only: (rows: SourceItem[]) => {
      items = rows
    },
    remove: () => {
      connector = undefined
    },
    disable: () => {
      connector = { ...work, work: { ...work.work!, briefs: false } }
    },
  }
}

function scheduleThread(app: Fixture) {
  const { store: s, worker: w } = app
  const a = s.put('approvals', {
    ...entity(),
    channel: mainId,
    state: 'approved',
    title: 'Sent',
    preview: 'Sent earlier',
    action: {
      type: 'send_email',
      connectorId: google.id,
      to: ['test@example.org'],
      subject: 'Topic',
      body: 'Synthetic message',
    },
    result: { message: 'Accepted', id: 'receipt' },
  })
  const origin = s.addMessage({ role: 'assistant', channel: mainId, approval: a.id, text: 'Ready.' })
  changeFollowCheck(
    s,
    w.kit,
    origin.id,
    { action: 'gmail', updatedAt: origin.updatedAt },
    Date.now() - 3 * 86400000,
  )
  return origin.id
}

for (const kind of ['brief', 'checkin']) {
  test(kind + ' rechecks access and Done after awaiting the mailbox, before ranking or suggestions', async (t) => {
    const app = await appFixture(t, async function* () {
      yield '{"picks":[1]}'
    })
    const { store: s, worker: w, calls } = app
    const state = grants(app)
    const origin = scheduleThread(app)
    const [row] = (await state.inbox.list()).rows
    s.meta('preferences', { ...s.settings, prepare: true, model: { provider: 'codex', model: '' } })
    let checked = false
    w.kit.threadActivity = async (id, key) => {
      await Promise.resolve()
      assert.equal(id, google.id)
      assert.equal(key, 'receipt')
      checked = true
      state.disable()
      state.inbox.mark([row.key], true)
      return false
    }
    const reply = w.runRoutine(s.need('routines', kind), false)!
    w.kick()
    await idle(s)
    assert.equal(checked, true)
    assert.equal(calls.length, 1)
    const result = s.need('messages', reply.id)
    assert.equal(result.status, 'done', result.error)
    assert.equal(result.quietLinks?.[0].message, origin)
    assert.deepEqual(
      result.sources?.map((r) => r.id),
      [state.safe.id],
    )
    assert.deepEqual(
      result.brief?.items.map((r) => r.source),
      [1],
    )
    assert.doesNotMatch(JSON.stringify([calls, result, s.all('tasks'), s.getMeta('seen', {})]), hidden)
    assert.equal(s.all('jobs').length, 1)
  })

  test(
    kind + ' discards stale rank numbers, never reranks online and suggests only current sources',
    async (t) => {
      let revoke: () => void
      const app = await appFixture(t, async function* () {
        await Promise.resolve()
        revoke()
        yield '{"picks":[1,2]}'
      })
      const { store: s, worker: w, calls } = app
      const state = grants(app)
      const [row] = (await state.inbox.list()).rows
      revoke = () => {
        state.remove()
        state.inbox.mark([row.key], true)
      }
      s.meta('preferences', { ...s.settings, prepare: true })
      const message = w.runRoutine(s.need('routines', kind), false)!
      w.kick()
      await idle(s)
      const result = s.need('messages', message.id)
      assert.equal(calls.length, 1)
      assert.match(JSON.stringify(calls), /private-2114-key/)
      assert.match(JSON.stringify(calls), /private-7726-key/)
      assert.equal(result.status, 'done', result.error)
      assert.deepEqual(
        result.sources?.map((i) => i.id),
        [state.safe.id],
      )
      assert.deepEqual(
        result.brief?.items.map((i) => [i.title, i.source]),
        [['Safe note', 1]],
      )
      assert.doesNotMatch(JSON.stringify([result, s.all('tasks'), s.getMeta('seen', {})]), hidden)
      assert.equal(s.all('approvals').length, 0)
      assert.equal(s.all('jobs').length, 1)
    },
  )
}

test('when ranking loses its last grant, a scheduled check stays silent and available work is not marked seen', async (t) => {
  let disable: () => void
  const app = await appFixture(t, async function* () {
    disable()
    yield '{"picks":[1]}'
  })
  const { store: s, worker: w, calls } = app
  const state = grants(app)
  state.only([item])
  disable = state.disable
  const reply = w.runRoutine(s.need('routines', 'checkin'), false)!
  w.kick()
  await idle(s)
  const result = s.need('messages', reply.id)
  assert.equal(result.status, 'done')
  assert.equal(calls.length, 1)
  assert.ok(result.internal)
  assert.equal(result.sources, undefined)
  assert.equal(result.brief, undefined)
  assert.ok(!s.all('tasks').some((t) => t.sourceId === item.id))
  assert.deepEqual(s.getMeta('seen', {}), {})
})

test('turning history off during ranking excludes task titles and deferred reviews from another channel', async (t) => {
  const app = await appFixture(t, async function* () {
    s.meta('preferences', { ...s.settings, history: false })
    yield '{"picks":[1]}'
  })
  const { store: s, worker: w } = app
  const state = grants(app)
  state.only([state.safe])
  const privateChannel = addChannel(s)
  newTask(s, { channel: privateChannel.id, text: 'Check private account private-2114-key' }, 'review')
  const local = newTask(s, { channel: mainId, text: 'Review options' }, 'review')
  const reply = w.runRoutine(s.need('routines', 'brief'), false)!
  w.kick()
  await idle(s)
  const result = s.need('messages', reply.id)
  assert.equal(result.status, 'done', result.error)
  assert.doesNotMatch(JSON.stringify(result), /private-2114-key/)
  assert.equal(result.brief?.items[0].task, local.id)
})

for (const when of ['queued', 'reading', 'writing', 'unchanged'] as const) {
  test('automatic reply respects the preparation setting when ' + when, async (t) => {
    let disable: () => void
    const app = await appFixture(t, async function* () {
      if (when === 'writing') disable()
      yield '{"subject":"Test response","body":"For review only."}'
    })
    const { store: s, worker: w, calls } = app
    const state = grants(app)
    state.only([mail])
    // A read-only source and a different send-capable account must still
    // produce a local draft. The scheduled worker cannot choose that account.
    const accounts = w.kit.list
    w.kit.list = () => [
      ...accounts(),
      { ...google, id: 'alternate', name: 'other@example.org', actions: ['send_email'] },
    ]
    s.meta('preferences', { ...s.settings, prepare: true })
    disable = () => s.meta('preferences', { ...s.settings, prepare: false })
    let reads = 0
    w.kit.detail = async (_id, _signal, background) => {
      reads++
      assert.equal(background, true)
      if (when === 'reading') disable()
      return mail
    }
    const message = enqueue(
      s,
      { channel: mainId, sourceId: mail.id, text: 'Draft a reply to this email for my review.', intent: 'email' },
      { noInput: true, scheduled: true, scheduledBy: 'brief' },
    )
    if (when === 'queued') disable()
    w.kick()
    await idle(s)
    const result = s.need('messages', message.id)
    assert.equal(reads, when === 'queued' ? 0 : 1)
    assert.equal(calls.length, when === 'queued' || when === 'reading' ? 0 : 1)
    assert.equal(s.all('approvals').length, when === 'unchanged' ? 1 : 0, result.error)
    if (when === 'unchanged') {
      assert.equal(result.status, 'done', result.error)
      assert.equal(result.sources?.[0].id, mail.id)
      const [draft] = s.all('approvals')
      assert.ok(draft.action.type === 'draft_email')
      assert.deepEqual(draft.action.to, ['kim@example.org'])
      assert.throws(() => s.proposal(draft.id), /no longer available/)
    } else {
      assert.equal(result.sources, undefined)
      assert.doesNotMatch(JSON.stringify(result), hidden)
    }
  })
}

test('a scheduled answer cannot publish model text or citations after a connector opts out mid-stream', async (t) => {
  let disable: () => void
  const app = await appFixture(t, async function* () {
    yield 'Sensitive payroll'
    disable()
    yield ' private-2114-key'
  })
  const { store: s, worker: w, calls } = app
  const state = grants(app)
  state.only([item])
  disable = state.disable
  const message = enqueue(
    s,
    { channel: mainId, text: 'Search Slack for "urgent"' },
    { noInput: true, scheduled: true },
  )
  w.kick()
  await idle(s)
  const result = s.need('messages', message.id)
  assert.equal(calls.length, 1)
  assert.match(JSON.stringify(calls), /private-2114-key/)
  assert.equal(result.status, 'error')
  assert.equal(result.sources, undefined)
  assert.doesNotMatch(JSON.stringify([result, s.all('tasks')]), hidden)
  assert.equal(s.all('approvals').length, 0)
})

test('an automatic meeting pre-read drops its original event when access changes while gathering other sources', async (t) => {
  const app = await appFixture(t)
  const { worker: w, store: s } = app
  const future = new Date(Date.now() + 3600000).toISOString()
  let permit = true
  const event: SourceItem = {
    kind: 'event',
    connectorId: work.id,
    id: 'meeting-id',
    source: 'Calendar',
    date: future,
    start: future,
    title: 'Jacaranda briefing',
    snippet: 'Private event',
  }
  w.kit.list = () => [
    google,
    { ...work, kind: 'calendly', sources: ['event'], work: { target: 'owner@example.org', briefs: permit } },
  ]
  w.kit.detail = async () => event
  w.kit.search = async () => {
    permit = false
    return { items: [], errors: [], truncated: false }
  }
  const j = job(
    s,
    'Prepare a concise agenda for this meeting using its details, related email and files.',
    'artifact',
    { kind: 'document', sourceId: event.id },
  )
  j.scheduled = true
  j.scheduledBy = 'brief'
  const result = await sourcesFor(w.kit, j, s.settings.timezone, new AbortController().signal)
  assert.equal(permit, false)
  assert.deepEqual(result.items, [])
  assert.ok(result.truncated)
})

test('a queued connector checks consent when the read pool actually reaches it', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const state = workFixture(t)
  for (const grant of [github, slack, notion]) await kit.connectWork({ ...grant, briefs: true })
  const last = await kit.connectWork({ ...hubspot, briefs: true })
  state.calls.length = 0
  const pending = Promise.withResolvers<void>()
  state.pause = async () => pending.promise
  const results = kit.recent({ background: true })
  kit.workBriefs(last.id, false)
  pending.resolve()
  const result = await results
  assert.deepEqual(result.errors, [])
  assert.ok(state.calls.length > 0)
  assert.ok(state.calls.every((c) => c.hostname !== 'api.hubapi.com'))
  assert.ok(result.items.every((item) => item.connectorId !== last.id))
})
