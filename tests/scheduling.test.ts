import assert from 'node:assert/strict'
import test from 'node:test'
import { Temporal } from '@js-temporal/polyfill'
import { mainId, scheduleText, type Schedule } from '../shared/app.ts'
import { nextDue, parseRoutine, quietUntil, zoned } from '../server/time.ts'
import { deferUntil, markFollowUps, pendingFollowUps } from '../server/attention.ts'
import { createRoutine, enqueue, newTask } from '../server/intent.ts'
import { prepare, decide } from '../server/reviews.ts'
import { updateRoutine } from '../server/workspace.ts'
import { application } from '../server/app.ts'
import { addChannel, folder, idle, workspace } from './harness.ts'

const zone = 'Australia/Melbourne'
function stamp(value: string, tz = zone) {
  return Temporal.PlainDateTime.from(value).toZonedDateTime(tz).epochMilliseconds
}
const now = stamp('2026-12-17T07:45')
const local = (date: number) => zoned(date, zone).toPlainDateTime().toString({ smallestUnit: 'minute' })

test('natural reminders, weekday sets, intervals and named monthly dates keep the request intact', () => {
  for (const [text, prompt, schedule] of [
    [
      'Every Friday at 3 pm, list what I committed to this week.',
      'list what I committed to this week',
      { type: 'weekly', days: [5], time: '15:00' },
    ],
    ['Remind me in 5 minutes to take a break.', 'take a break', { type: 'once', at: now + 300000 }],
    [
      'Can you remind me to go swimming tomorrow at 9 am?',
      'go swimming?',
      { type: 'once', at: stamp('2026-12-18T09:00') },
    ],
    [
      'Remind me every Monday and Thursday at 7:45 am to stretch.',
      'stretch',
      { type: 'weekly', days: [1, 4], time: '07:45' },
    ],
    [
      'Every day at 9 am and 4 pm, summarize my inbox.',
      'summarize my inbox',
      { type: 'checkin', times: ['09:00', '16:00'] },
    ],
    ['Check my inbox every 45 minutes', 'Check my inbox', { type: 'interval', minutes: 45 }],
    [
      'Remind me to pay rent on the first day of every month.',
      'pay rent',
      { type: 'monthly', day: 1, time: '08:00' },
    ],
    [
      'Every month on the 16th at noon, check my budget.',
      'check my budget',
      { type: 'monthly', day: 16, time: '12:00' },
    ],
    [
      'Every other Tuesday at noon, check my email.',
      'check my email',
      { type: 'fortnightly', date: '2026-12-22', time: '12:00' },
    ],
    [
      'Every weekday at 08:30, show open tasks.',
      'show open tasks',
      { type: 'weekly', days: [1, 2, 3, 4, 5], time: '08:30' },
    ],
  ] as const) {
    const result = parseRoutine(text, zone, now)
    assert.equal(result?.prompt, prompt, text)
    assert.deepEqual(result?.schedule, schedule, text)
    assert.ok(nextDue(result!.schedule, zone, now)! > now, text)
    assert.ok(scheduleText(result!.schedule, zone).length > 4)
  }
})
test('discussing jobs, ambiguous times or asking for a weekly template never installs a schedule', () => {
  for (const text of [
    'Create a weekly budget spreadsheet.',
    'Make a daily routine checklist.',
    'Write a monthly report about my swimming.',
    'Do I have anything on Tuesdays?',
    'What happens every week?',
    'Pause my weekly review',
    'Show me my daily brief',
    'Give me my morning brief',
    'Create a poster saying “every day is an adventure”.',
    'Every day at 27:30, prepare a report.',
    'Every 0 minutes, check my email.',
    'Send me an example email about meeting every Wednesday.',
    'Remind me last Friday to reply.',
  ])
    assert.equal(parseRoutine(text, zone, now), undefined, text)
})
test('a reminder can be completed with a follow-up time only in the same conversation', (t) => {
  const s = workspace(t),
    other = addChannel(s)
  const initial = enqueue(s, { text: 'Remind me to buy tea', channel: mainId })
  assert.ok(initial.reminderPrompt)
  assert.equal(enqueue(s, { text: 'Tomorrow at 9 am', channel: other.id }).routine, undefined)
  const reply = enqueue(s, { text: 'Tomorrow at 9 am', channel: mainId })
  assert.equal(s.need('routines', reply.routine!).prompt, 'buy tea')
  const count = s.all('routines').length
  enqueue(s, { text: 'Tomorrow at 9 am', channel: mainId })
  assert.equal(s.all('routines').length, count)
  const edit = (text: string) => enqueue(s, { channel: mainId, text })
  edit('Pause my buy tea reminder')
  assert.equal(s.need('routines', reply.routine!).enabled, false)
  edit('Resume my buy tea reminder')
  assert.equal(s.need('routines', reply.routine!).enabled, true)
  edit('Delete my buy tea reminder')
  assert.ok(s.need('routines', reply.routine!).deletedAt)
})
test('calendar recurrence stays at wall time in DST transitions and short months', () => {
  const morning: Schedule = { type: 'weekly', days: [0], time: '08:30' }
  const weekly = (value: string) => nextDue(morning, zone, stamp(value))!
  assert.equal(weekly('2026-09-27T08:30') - stamp('2026-09-27T08:30'), 167 * 3600000)
  assert.equal(weekly('2026-03-29T08:30') - stamp('2026-03-29T08:30'), 169 * 3600000)
  assert.equal(local(nextDue({ ...morning, time: '02:30' }, zone, stamp('2026-10-04T00:01'))!), '2026-10-04T03:30')
  const second = nextDue({ ...morning, time: '02:30' }, zone, stamp('2026-04-05T02:30'))!
  assert.equal(local(second), '2026-04-12T02:30')
  const month: Schedule = { type: 'monthly', day: 31, time: '10:00' }
  const feb = nextDue(month, zone, stamp('2028-01-31T10:00'))!
  assert.equal(local(feb), '2028-02-29T10:00')
  assert.equal(local(nextDue(month, zone, feb)!), '2028-03-31T10:00')
  const alt: Schedule = { type: 'fortnightly', date: '2026-09-27', time: '10:00' }
  assert.equal(local(nextDue(alt, zone, stamp('2026-09-27T10:00'))!), '2026-10-11T10:00')
})
test('quiet hours span midnight and DST, check-ins wait for a pause and explicit reminders stay on time', (t) => {
  const s = workspace(t),
    p = { timezone: zone, quietStart: '23:00', quietEnd: '07:30' }
  s.meta('preferences', { ...s.settings, ...p })
  assert.equal(quietUntil(p, stamp('2026-10-03T22:59')), undefined)
  assert.equal(quietUntil(p, stamp('2026-10-03T23:00')), stamp('2026-10-04T07:30'))
  assert.equal(quietUntil(p, stamp('2026-10-04T05:15')), stamp('2026-10-04T07:30'))
  assert.equal(quietUntil(p, stamp('2026-10-04T07:30')), undefined)
  assert.equal(quietUntil({ ...p, quietEnd: '23:00' }, stamp('2026-10-04T00:30')), undefined)
  s.meta('lastInteraction', now - 60000)
  const check = s.need('routines', 'checkin')
  assert.equal(deferUntil(s, check, now), now + 4 * 60000)
  assert.equal(deferUntil(s, check, now + 4 * 60000), undefined)
  assert.equal(deferUntil(s, { ...check, kind: 'reminder' }, stamp('2026-10-04T00:15')), undefined)
})
test('the first connected check survives quiet hours and a restart, and Run now satisfies it once', async (t) => {
  const evening = stamp('2026-12-16T23:30')
  t.mock.timers.enable({ apis: ['Date'], now: evening })
  const dir = folder(t)
  const regular = stamp('2026-12-17T08:00')
  const wake = stamp('2026-12-17T07:30')
  let app = await application({ dir, worker: false })
  try {
    const s = app.store
    s.meta('preferences', { ...s.settings, timezone: zone })
    s.patch('routines', 'brief', { enabled: false })
    s.patch('routines', 'checkin', { next: regular })
    // The built-in inbox and sample records cannot trigger an extra run.
    const examples = app.worker.kit.connectInbox(true)
    app.worker.tick(evening)
    assert.equal(s.need('routines', 'checkin').next, regular)
    app.worker.kit.disconnect(examples.id)
    app.worker.kit.connectFolder(folder(t))
    app.worker.tick(evening)
    assert.equal(s.need('routines', 'checkin').next, wake)
    assert.equal(s.all('jobs').length, 0)
    await app.close()
    app = await application({ dir, worker: false })
    app.worker.tick(wake - 1)
    assert.equal(app.store.all('jobs').length, 0)
    assert.equal(app.store.need('routines', 'checkin').next, wake)
    const result = app.worker.runRoutine(app.store.need('routines', 'checkin'))
    assert.ok(result)
    app.worker.kick()
    await idle(app.store)
    assert.equal(app.store.need('routines', 'checkin').next, regular)
    await app.close()
    app = await application({ dir, worker: false })
    app.worker.tick(wake)
    assert.equal(app.store.all('jobs').length, 1)
    app.worker.tick(regular)
    await idle(app.store)
    assert.equal(app.store.all('jobs').length, 2)
    assert.equal(app.store.need('routines', 'checkin').next, stamp('2026-12-17T11:00'))
  } finally {
    await app.close()
  }
})

test('upgrading a connected workspace with a prior check does not add a new run', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const app = await application({ dir: folder(t), worker: false })
  try {
    const { store: s, worker: w } = app
    s.meta('preferences', { ...s.settings, timezone: zone })
    s.patch('routines', 'brief', { enabled: false })
    const next = stamp('2026-12-17T08:00')
    w.kit.connectFolder(folder(t))
    s.patch('routines', 'checkin', { last: now + 1000, next })
    w.tick(now + 2000)
    assert.equal(s.all('jobs').length, 0)
    assert.equal(s.need('routines', 'checkin').next, next)
    w.tick(next)
    await idle(s)
    assert.equal(s.all('jobs').length, 1)
  } finally {
    await app.close()
  }
})

test('a due reminder fires exactly once across restarts and after a pause', async (t) => {
  const dir = folder(t)
  let app = await application({ dir, worker: false })
  try {
    const at = Date.now() + 60000
    const s = app.store
    s.all('routines').forEach((r) => s.patch('routines', r.id, { enabled: false }))
    const r = createRoutine(s, {
      kind: 'reminder',
      schedule: { type: 'once', at },
      channel: mainId,
      title: 'Book room',
      prompt: 'Book room',
    })
    s.meta('preferences', { ...s.settings, background: false })
    app.worker.tick(at + 10)
    assert.equal(s.need('routines', r.id).last, undefined)
    s.meta('preferences', { ...s.settings, background: true })
    await app.close()
    app = await application({ dir, worker: false })
    app.worker.tick(at + 40)
    app.worker.tick(at + 100)
    await app.close()
    app = await application({ dir, worker: false })
    app.worker.tick(at + 1000)
    assert.equal(app.store.all('messages').filter((m) => m.routine === r.id).length, 1)
    assert.equal(app.store.need('routines', r.id).enabled, false)
    assert.equal(app.store.need('routines', r.id).next, null)
  } finally {
    await app.close()
  }
})
test('a deferred draft resurfaces once across restarts with no new sources and never after decline', async (t) => {
  const dir = folder(t)
  let app = await application({
    dir,
    worker: false,
    stream: async function* () {
      throw Error('No inference needed.')
    },
  })
  try {
    const s = app.store,
      task = newTask(s, { text: 'Draft mail', channel: mainId }, 'input')
    const a = prepare(s, app.worker.kit, mainId, task.id, {
      type: 'draft_email',
      subject: 'Review me',
      to: [],
      body: 'Hello',
    })
    const later = await decide(s, app.worker.kit, a.id, 'later', a.updatedAt)
    assert.equal(pendingFollowUps(s, later.updatedAt + 29 * 60000).length, 0)
    assert.equal(pendingFollowUps(s, later.updatedAt + 30 * 60000).length, 1)
    await app.close()
    app = await application({
      dir,
      worker: false,
      stream: async function* () {
        throw Error('No inference needed.')
      },
    })
    const store = app.store
    for (let i = 0; i < 2; i++) {
      app.worker.runRoutine(store.need('routines', 'brief'), false)
      app.worker.kick()
      await idle(store)
    }
    const visible = store.all('messages').filter((m) => m.routine === 'brief' && !m.internal)
    assert.equal(visible.filter((m) => m.followUps?.some((f) => f.approval === a.id)).length, 1)
    assert.equal(pendingFollowUps(store, Date.now() + 86400000, true).length, 0)
    await decide(store, app.worker.kit, a.id, 'decline', later.updatedAt)
    assert.equal(pendingFollowUps(store, Date.now() + 3 * 86400000, true).length, 0)
  } finally {
    await app.close()
  }
})
test('inactive and resolved items are excluded from follow-ups and new revisions can reappear', (t) => {
  const s = workspace(t)
  const task = newTask(s, { text: 'Scope', channel: mainId }, 'review')
  const now = task.updatedAt + 2 * 86400000
  const first = pendingFollowUps(s, now)
  assert.deepEqual(
    first.map((item) => item.item.task),
    [task.id],
  )
  markFollowUps(s, first)
  assert.deepEqual(pendingFollowUps(s, now), [])
  s.patch('tasks', task.id, { status: 'input' })
  assert.equal(pendingFollowUps(s, now).length, 1)
  s.patch('tasks', task.id, { status: 'done' })
  assert.equal(pendingFollowUps(s, now).length, 0)
})

test('a malformed scheduled visit fails once on cold startup and a sibling reminder still runs', async (t) => {
  const dir = folder(t)
  let app = await application({ dir, worker: false })
  try {
    const s = app.store
    const entry = {
      title: 'Check site',
      kind: 'routine' as const,
      channel: mainId,
      prompt: 'Check https://example.com',
      schedule: { type: 'once' as const, at: Date.now() + 60000 },
    }
    const prompt = 'Check http://localhost:8080/status'
    assert.throws(() => createRoutine(s, { ...entry, prompt }))
    const bad = createRoutine(s, entry)
    const good = createRoutine(s, { ...entry, title: 'Call', kind: 'reminder', prompt: 'Call.' })
    assert.throws(() => updateRoutine(s, bad.id, { prompt }))
    // Simulate an outdated saved prompt from before save-time validation.
    const due = Date.now() - 10
    s.patch('routines', bad.id, { prompt, next: due, schedule: { type: 'once', at: due } })
    s.patch('routines', good.id, { next: due, schedule: { type: 'once', at: due } })
    assert.throws(() => app.worker.runRoutine(s.need('routines', bad.id)))
    assert.equal(s.need('routines', bad.id).last, undefined)
    await app.close()
    for (let n = 0; n < 2; n++) {
      app = await application({ dir, worker: false })
      app.worker.start()
      app.worker.tick()
      const paused = app.store.need('routines', bad.id)
      assert.equal(paused.enabled, false)
      assert.equal(paused.next, null)
      assert.ok(paused.last)
      const messages = app.store.all('messages')
      assert.equal(messages.filter((m) => m.routine === good.id).length, 1)
      const alerts = messages.filter((m) => m.routine === bad.id)
      assert.equal(alerts.length, 1)
      assert.equal(alerts[0].status, 'error')
      assert.match(alerts[0].text, /paused/)
      assert.ok(alerts[0].error)
      assert.equal(app.store.liveJobs().length, 0)
      if (!n) await app.close()
    }
    const edited = updateRoutine(app.store, bad.id, { ...entry, enabled: true })
    assert.ok(edited.enabled && edited.next)
  } finally {
    await app.close()
  }
})

test('chat pause and deletion cancel queued automatic work and prepared drafts, leaving user jobs intact', async (t) => {
  const dir = folder(t)
  const app = await application({ dir, worker: false })
  const s = app.store
  try {
    const r = createRoutine(s, {
      channel: mainId,
      title: 'Writing report',
      prompt: 'Explain your progress.',
      kind: 'routine',
      schedule: { type: 'interval', minutes: 10 },
    })
    const manual = enqueue(s, { text: 'Explain a red panda.', channel: mainId })
    const schedule = app.worker.runRoutine(r, false)!
    const draft = enqueue(
      s,
      { channel: mainId, text: 'Prepare an email about the workshop.' },
      { noInput: true, scheduled: true, scheduledBy: r.id },
    )
    const other = enqueue(
      s,
      { channel: mainId, text: 'Prepare an email about a different meeting.' },
      { noInput: true, scheduled: true, scheduledBy: 'brief' },
    )
    const reply = enqueue(s, { text: 'Pause my Writing report routine', channel: mainId })
    assert.match(reply.text, /paused/)
    for (const item of [schedule, draft]) assert.equal(s.need('messages', item.id).status, 'stopped')
    for (const item of [manual, other]) assert.equal(s.need('messages', item.id).status, 'queued')
    enqueue(s, { text: 'Resume my Writing report routine', channel: mainId })
    const second = app.worker.runRoutine(s.need('routines', r.id), false)!
    enqueue(s, { text: 'Delete my Writing report routine', channel: mainId })
    assert.equal(s.need('messages', second.id).status, 'stopped')
    assert.ok(s.need('routines', r.id).deletedAt)
    enqueue(s, { text: 'Pause all scheduled tasks', channel: mainId })
    assert.equal(s.need('messages', other.id).status, 'stopped')
    assert.deepEqual(
      s.liveJobs().map((j) => j.output),
      [manual.id],
    )
  } finally {
    await app.close()
  }
})

test('a running model is cancelled when a pause commits and stays live if the pause rolls back', async (t) => {
  const dir = folder(t),
    started = Promise.withResolvers<AbortSignal>()
  const app = await application({
    dir,
    worker: false,
    stream: async function* (p) {
      const signal = p.signal!
      started.resolve(signal)
      yield 'Starting'
      if (!signal.aborted)
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
      signal.throwIfAborted()
    },
  })
  try {
    const s = app.store
    const reply = enqueue(
      s,
      { text: 'Explain your progress', channel: mainId },
      { scheduled: true, noInput: true },
    )
    app.worker.kick()
    const signal = await started.promise
    assert.throws(() =>
      s.atomic(() => {
        s.stopScheduled()
        throw Error('Rolled back')
      }),
    )
    assert.equal(signal.aborted, false)
    assert.ok(s.liveJobs().length)
    enqueue(s, { channel: mainId, text: 'Pause all scheduled tasks' })
    assert.equal(signal.aborted, true)
    assert.equal(s.need('messages', reply.id).status, 'stopped')
    assert.deepEqual(s.liveJobs(), [])
  } finally {
    await app.close()
  }
})
