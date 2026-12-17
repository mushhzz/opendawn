import assert from 'node:assert/strict'
import test from 'node:test'
import { mainId as channel, type Task } from '../shared/app.ts'
import { listen } from '../server/app.ts'
import { DAY } from '../server/connectors/time.ts'
import { newTask } from '../server/intent.ts'
import { rankedSuggestions, workRank } from '../server/proactive/order.ts'
import { renderUpdate, withEarlierSuggestions } from '../server/proactive/brief.ts'
import { taskPage } from '../server/task-list.ts'
import { appFixture, job, workspace } from './harness.ts'
import { mailAccount, suggestedTask } from './task-list-fixture.ts'

const now = Date.parse('2026-12-17T09:00:00+11:00')
const zone = 'Australia/Melbourne'
const kit = { list: () => [mailAccount] }

test('brief, open list and earlier suggestions rank by original evidence even when old mail was imported later', (t) => {
  const s = workspace(t)
  s.meta('preferences', { ...s.settings, timezone: zone })
  const j = job(s, 'Daily brief', 'brief')
  const items = [1, 2, 3, 4].map((n) => suggestedTask(s, n, now))
  const rows = items.map((i) => i.row)
  const make = (n: number, age: number, kind: 'request' | 'decision', priority = false, due?: string) => {
    const { task, row } = items[n]
    row.date = new Date(now - age).toISOString()
    const f = task.finding!
    return s.put('tasks', {
      ...task,
      updatedAt: now + age / 1000,
      priority,
      due,
      finding: { ...f, kind, observedAt: now - age, sources: [row] },
    })
  }
  const early = make(0, 9 * DAY, 'request', true)
  const older = make(1, DAY, 'request')
  const newer = make(2, 5000, 'request')
  const decision = make(3, 10_000, 'decision')
  const ids = () => taskPage(s, kit, j, 'open', undefined, now).taskList!.rows.map((r) => r.id)
  assert.deepEqual(ids(), [decision.id, newer.id, older.id, early.id])
  const checked = renderUpdate(
    s,
    j,
    rows,
    { reviews: new Map(), added: [], urgent: [], updated: 0, retired: 0 },
    now,
  )
  assert.deepEqual(
    checked?.brief?.items.map((i) => i.task),
    ids().slice(0, 3),
  )
  const earlier = withEarlierSuggestions(s, kit, j, [], undefined, now)
  assert.deepEqual(
    earlier?.brief?.earlier?.map((i) => i.id),
    ids().slice(0, 3),
  )
  assert.doesNotMatch(JSON.stringify(earlier), /Casey|mail-1|Oriole/)
  make(0, 9 * DAY, 'request', true, new Date(now + 60_000).toISOString())
  assert.equal(ids()[0], early.id)
  assert.equal(s.all('jobs').length, 0)
})

test('a receipt, expired meeting or quiet suggestion stays findable but cannot replace a real review', (t) => {
  const s = workspace(t)
  const j = job(s, 'Morning brief', 'brief')
  const { task, row } = suggestedTask(s, 1, now)
  const receipt = s.put('tasks', {
    ...task,
    finding: {
      ...task.finding!,
      sources: [{ ...row, title: 'Your receipt', snippet: 'Payment received. This is for your records.' }],
    },
  })
  const { task: meeting } = suggestedTask(s, 2, now)
  const expired = s.put('tasks', {
    ...meeting,
    due: new Date(now - 1000).toISOString(),
    finding: { ...meeting.finding!, kind: 'prepare' },
  })
  const review = newTask(s, { channel, text: 'Proof needs review' }, 'review')
  assert.equal(taskPage(s, kit, j, 'suggested', undefined, now).taskList?.total, 2)
  assert.equal(taskPage(s, kit, j, 'open', undefined, now).taskList?.rows[0].id, review.id)
  assert.equal(workRank(receipt, zone, now).eligible, false)
  assert.equal(workRank(expired, zone, now).eligible, false)
  assert.equal(workRank(task, zone, now, 'quiet').eligible, false)
  assert.equal(workRank(review, zone, now, 'quiet').eligible, true)
  assert.equal(withEarlierSuggestions(s, kit, j, [], undefined, now), undefined)
})

test('a suggestion held during reconciliation is absent from urgent notices and additional links', (t) => {
  const s = workspace(t)
  const j = job(s, 'Updates', 'checkin')
  const { task, row } = suggestedTask(s, 1, now)
  const { task: other, row: second } = suggestedTask(s, 2, now)
  const changes = { reviews: new Map(), added: [task], urgent: [task], updated: 0, retired: 0 }
  s.patch('tasks', task.id, {
    priority: false,
    finding: { ...task.finding!, needsCheck: { source: row, thread: 'newer' } },
  })
  assert.equal(renderUpdate(s, j, [row], changes, now), undefined)
  changes.urgent.push(other)
  const notice = renderUpdate(s, j, [row, second], changes, now)
  assert.deepEqual(
    notice?.brief?.items.map((entry) => entry.task),
    [other.id],
  )
  assert.equal(notice?.brief?.more, undefined)
  assert.deepEqual(
    notice?.sources?.map((entry) => entry.id),
    [second.id],
  )
})

test('a brief shortcut cannot start a revised task or a task pointing at a different source', async (t) => {
  const { store: s, server, worker } = await appFixture(t)
  worker.kit.list = kit.list
  const base = await listen(server)
  const j = job(s, 'Updates', 'checkin')
  const { task, row } = suggestedTask(s, 1, now)
  const changes = { reviews: new Map(), added: [task], urgent: [task], updated: 0, retired: 0 }
  const notice = renderUpdate(s, j, [row], changes, now)
  const card = notice?.brief?.items[0]
  assert.equal(card?.taskUpdatedAt, task.updatedAt)
  const start = (updatedAt?: number) =>
    fetch(base + '/api/tasks/' + task.id + '/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OpenDawn': '1' },
      body: JSON.stringify({ updatedAt }),
    })
  const revised = s.patch('tasks', task.id, { title: 'New approval request' })
  assert.notEqual(revised.updatedAt, task.updatedAt)
  assert.equal((await start(card?.taskUpdatedAt)).status, 409)
  const mismatch = s.patch('tasks', task.id, { sourceId: 'different' })
  assert.equal((await start(mismatch.updatedAt)).status, 409)
  assert.equal(workRank(mismatch, zone, now).eligible, false)
  assert.deepEqual(s.all('jobs'), [])
})

test('actionable requests outrank waiting for someone else and explicit work priorities win a tie', (t) => {
  const s = workspace(t)
  const make = (n: number, kind: NonNullable<Task['finding']>['kind']) => {
    const { task } = suggestedTask(s, n, now)
    return { ...task, due: undefined, priority: false, finding: { ...task.finding!, kind } }
  }
  const waiting = make(1, 'waiting'),
    request = make(2, 'request'),
    choice = make(3, 'decision'),
    blocker = make(4, 'blocked')
  const tasks = [waiting, request, choice, blocker]
  assert.deepEqual(
    rankedSuggestions(tasks, zone, now, () => 'normal'),
    [blocker, choice, request, waiting],
  )
  assert.deepEqual(
    rankedSuggestions(tasks, zone, now, (t) => (t === request ? 'prioritize' : t === choice ? 'quiet' : 'normal')),
    [request, blocker, waiting],
  )
})
