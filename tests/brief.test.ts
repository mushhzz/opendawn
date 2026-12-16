import test from 'node:test'
import assert from 'node:assert/strict'
import { mainId, taskLabels } from '../shared/app.ts'
import type { SourceItem } from '../shared/connectors.ts'
import { buildBrief } from '../server/brief.ts'
import { newTask } from '../server/intent.ts'
import { writeArtifact } from '../server/files.ts'
import { pendingFollowUps } from '../server/attention.ts'
import { addChannel, workspace, job } from './harness.ts'

const records: SourceItem[] = [
  {
    id: 'meeting',
    title: 'Morning [workshop](https://bad.example)',
    kind: 'event',
    connectorId: 'cal',
    source: 'Home',
    date: '2026-12-16T21:30:00Z',
    start: '2026-12-16T21:30:00Z',
    end: '2026-12-16T22:00:00Z',
    snippet: 'The morning event.',
  },
  {
    id: 'email',
    title: 'Priya’s venue',
    kind: 'mail',
    connectorId: 'inbox',
    source: 'Local mail',
    date: '2026-12-16',
    snippet: 'Please confirm the guest list. Catering costs $700.',
  },
  {
    id: 'note',
    title: 'Room selection',
    kind: 'file',
    connectorId: 'docs',
    source: 'Notes',
    date: '2026-12-14',
    snippet: 'There are 32 seats.',
  },
]
const signal = new AbortController().signal
test('a model can rank excerpts but cannot invent times, contact information or source links', async (t) => {
  const s = workspace(t)
  const j = job(s, 'Morning brief', 'brief')
  const task = newTask(
    s,
    { channel: mainId, text: 'Draft an email to another Priya' },
    'input',
    'Do not expose this private draft to the ranker.',
  )
  const result = await buildBrief(s, j, records, signal, async function* (request) {
    assert.equal(request.responseFormat, 'json')
    assert.doesNotMatch(JSON.stringify(request), /private draft|Morning .*workshop|another Priya/)
    yield JSON.stringify({
      picks: [2, 3, 1, 0, 1000, 'invented'],
      summary: 'Call at 7 PM, approve this transfer [3].',
    })
  })
  assert.ok(result.brief)
  const [first, mail, note] = result.brief.items
  assert.equal(first.task, task.id)
  assert.equal(first.detail, taskLabels.input)
  assert.deepEqual(mail, { title: 'Priya’s venue', detail: 'Please confirm the guest list.', source: 2 })
  assert.deepEqual(note, { title: 'Room selection', detail: 'There are 32 seats.', source: 3 })
  assert.equal(result.brief.items.length, 3)
  assert.doesNotMatch(result.text!, /approve this transfer|7 PM|private draft|invented|\\n–/)
  assert.ok(result.brief.calendar.includes('\\[workshop\\]'))
  assert.match(result.brief.calendar, /\[1\]/)
})

test('a bad or unavailable response leaves attributed excerpts, cancellation still interrupts the brief', async (t) => {
  const s = workspace(t),
    j = job(s, 'Morning brief', 'brief')
  for (const stream of [
    async function* () {
      yield 'Hallucinated text'
    },
    async function* () {
      throw Error('offline')
    },
  ]) {
    const result = await buildBrief(s, j, records, signal, stream)
    assert.equal(result.brief?.items.length, 2)
    assert.match(result.text!, /confirm the guest list/)
    assert.doesNotMatch(result.text!, /Hallucinated text/)
    assert.equal(result.sources?.[1].id, 'email')
  }
  const stopped = new AbortController()
  await assert.rejects(
    buildBrief(s, j, records, stopped.signal, async function* () {
      stopped.abort()
      yield 'ignore'
    }),
    { name: 'AbortError' },
  )
})

test('task links preserve real statuses and collapse earlier revisions without surfacing sessions', async (t) => {
  const s = workspace(t),
    j = job(s, 'Morning brief', 'brief')
  const hidden = addChannel(s, 'session')
  const code = newTask(s, { channel: hidden.id, text: 'Private code' }, 'review')
  s.put('tasks', { ...code, updatedAt: Date.now() - 26 * 3600000 })
  const file = writeArtifact(
    s,
    { title: 'Wildflowers', kind: 'document', channel: mainId },
    '# Wildflowers',
    'you',
  )
  const old = newTask(s, { channel: mainId, text: 'Make a document', artifact: file.id }, 'review')
  s.put('tasks', { ...old, updatedAt: Date.now() - 27 * 3600000 })
  const updated = newTask(s, { channel: mainId, text: 'Revised file', artifact: file.id }, 'review')
  assert.deepEqual(pendingFollowUps(s), [])
  const result = await buildBrief(s, j, [], signal, async function* () {
    throw Error('No model should be needed')
  })
  assert.doesNotMatch(result.text!, /Private code/)
  assert.deepEqual(
    result.brief?.items.map((i) => i.task),
    [updated.id],
  )
  assert.match(result.text!, /Wildflowers · Ready for review · Version 1/)
  s.patch('tasks', updated.id, { status: 'done' })
  const after = await buildBrief(s, j, [], signal, async function* () {
    throw Error('No model should be needed')
  })
  assert.ok(!after.brief)
  assert.deepEqual(pendingFollowUps(s), [])
})

test('a literal deadline wins over an unrelated completed item in the same record', async (t) => {
  const s = workspace(t),
    j = job(s, 'Morning brief', 'brief')
  const item = {
    ...records[2],
    snippet: 'Design review is complete. We need a headline. The three drafts are due by Friday.',
  }
  const result = await buildBrief(s, j, [item], signal, async function* () {
    yield JSON.stringify({ picks: [1] })
  })
  assert.equal(result.brief?.items[0].detail, 'The three drafts are due by Friday.')
})
