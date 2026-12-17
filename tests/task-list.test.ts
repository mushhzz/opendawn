import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mainId as channel, type TaskView } from '../shared/app.ts'
import { enqueue, newTask } from '../server/intent.ts'
import { Inbox } from '../server/inbox.ts'
import { nextTaskPage, taskPage } from '../server/task-list.ts'
import { InvalidModelJson, ModelOutputLimit } from '../server/providers/wire.ts'
import { addChannel, appFixture, idle, job, workspace } from './harness.ts'
import { mailAccount, suggestedTask } from './task-list-fixture.ts'

async function fixture(t: TestContext, count = 3) {
  const selection = {
    view: 'suggested',
    actions: ['complete'],
    changes: [{ id: '2', action: 'complete' }],
    skip: false,
    truncated: false,
    intent: 'list',
    scope: 'new_subject',
    topic: '',
    structured: undefined as string | undefined,
    duringSelection: () => {},
    beforeCall: () => {},
    duringEdit: () => {},
  }
  const {
    store: s,
    worker: w,
    calls,
  } = await appFixture(t, async function* (r) {
    const tool = r.tools?.[0]
    if (tool?.definition.name === 'list_tasks') {
      selection.beforeCall()
      if (selection.truncated) throw new ModelOutputLimit('The local tool call was truncated')
      if (selection.skip) yield 'There is nothing in the list.'
      else tool.call = { view: selection.view }
    } else if (tool?.definition.name === 'update_tasks') {
      selection.duringEdit()
      if (selection.skip) yield 'Done!'
      else tool.call = { changes: selection.changes }
    } else if (r.jsonSchema && r.system.includes('Choose intent before view')) {
      yield JSON.stringify({
        intent: selection.intent,
        view: selection.view,
        ...(r.system.includes('First extract topic') && { topic: selection.topic }),
      })
    } else if (r.jsonSchema && r.system.includes('actions array'))
      yield JSON.stringify({
        actions: selection.actions,
        ...(r.system.includes('First choose scope') && { scope: selection.scope }),
      })
    else if (r.jsonSchema && r.system.includes('JSON arguments')) {
      selection.duringSelection()
      yield selection.structured ?? JSON.stringify({ changes: selection.changes })
    } else yield 'Unrelated chat.'
  })
  const kit = w.kit
  const reads: string[] = []
  kit.list = () => [mailAccount]
  kit.recent = async () => {
    reads.push('recent')
    return { items: [], errors: [], truncated: false }
  }
  const items = Array.from({ length: count }, (_, i) => suggestedTask(s, i + 1))
  kit.detail = async (id) => {
    reads.push(id)
    return items.find((i) => i.row.id === id)!.row
  }
  kit.executeApproved = async () => {
    throw new Error('No sends in this fixture')
  }
  const send = async (text: string, desktopChat = true) => {
    const out = enqueue(s, { channel, text }, { desktopChat, chatConnections: () => kit.list() })
    w.kick()
    await idle(s)
    const answer = s.need('messages', out.id)
    assert.equal(answer.status, 'done', answer.error)
    return answer
  }
  return { s, w, kit, reads, calls, items, selection, send }
}

test('the local list tool selects a view without receiving tasks, history, mail or real IDs', async (t) => {
  const { s, send, items, calls, reads, selection } = await fixture(t)
  s.addMessage({ channel, role: 'assistant', text: 'Unrelated personal detail' })
  const other = addChannel(s)
  newTask(s, { channel: other.id, text: 'Review secret project' }, 'later')
  const personal = newTask(s, { channel, text: 'Book a cabin' }, 'later')
  const before = s.all('tasks')
  const out = await send('What tasks have you suggested for me?')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].tools?.[0].definition.name, 'list_tasks')
  assert.doesNotMatch(
    JSON.stringify(calls),
    /Casey|Oriole|Cedar|Alpine|cabin|mail-1|personal detail|secret project/,
  )
  assert.equal(out.command, true)
  assert.deepEqual(
    out.taskList?.rows.map((r) => r.id),
    items.map((i) => i.task.id),
  )
  assert.doesNotMatch(JSON.stringify(out), /Oriole|Cedar|Alpine|Casey|cabin|mail-1/)
  selection.skip = true
  selection.view = 'open'
  const open = await send('What needs my attention?')
  assert.equal(calls.length, 3)
  assert.equal(calls[2].responseFormat, 'json')
  assert.equal(open.taskList?.total, 4)
  assert.ok(open.taskList?.rows.some((r) => r.id === personal.id))
  assert.doesNotMatch(open.text, /nothing/)
  assert.equal((await send('Find my open tasks')).taskList?.total, 4)
  assert.deepEqual(s.all('tasks'), before)
  assert.deepEqual(reads, [])
  assert.equal(s.all('approvals').length, 0)
})

test('a first question about priorities shows a real page, focuses one row and binds a follow-up', async (t) => {
  const { s, items, send, calls, selection, reads } = await fixture(t)
  selection.view = 'next'
  selection.intent = 'recommend'
  const first = await send('What should I do first?')
  assert.equal(first.taskList?.total, 3)
  assert.equal(first.taskListOrigin, undefined)
  assert.deepEqual(first.taskFocus, { ...first.taskList!.rows[0], position: 1 })
  assert.match(first.text, /start with #1.*important/)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].responseFormat, 'json')
  assert.equal(calls[0].tools, undefined)
  assert.doesNotMatch(JSON.stringify([calls, first]), /Oriole|Alpine|Cedar|Casey|mail-1/)
  assert.deepEqual(reads, [])
  selection.actions = ['start']
  selection.changes = [{ id: '1', action: 'start' }]
  const started = await send('Go ahead and start it')
  assert.deepEqual(started.plan, [items[0].task.id])
  assert.deepEqual(reads, [items[0].row.id])
  assert.equal(s.need('tasks', items[1].task.id).status, 'suggested')
})

test('ambiguous personal questions stay with the current discussion and explicit counts still work', async (t) => {
  const { s, calls, send, selection, reads } = await fixture(t)
  s.addMessage({ channel, role: 'assistant', text: 'The first step to fix a tap is to turn off the water.' })
  assert.equal((await send('What should I do first?')).taskList, undefined)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].responseFormat, undefined)
  selection.truncated = true
  const count = await send('How many tasks do I have?')
  assert.equal(count.taskList?.total, 3)
  assert.equal(calls.length, 3)
  assert.equal(calls[2].responseFormat, 'json')
  assert.equal(calls[2].messages.length, 1)
  assert.doesNotMatch(JSON.stringify(calls[2]), /turn off the water|Oriole/)
  assert.deepEqual(reads, [])
})

test('advice, new ideas and named tasks cannot open a page on a conflicting view selection', async (t) => {
  const { s, calls, selection, send, reads } = await fixture(t)
  s.meta('preferences', { ...s.settings, model: { provider: 'openai', model: 'fixture' } })
  const before = s.all('tasks')
  for (const [intent, question] of [
    ['new', 'Give me a list of tasks for a trip'],
    ['advice', 'Is a task list useful?'],
    ['named', 'Is the Cedar task done?'],
  ]) {
    selection.intent = intent
    const n = calls.length
    const out = await send(question)
    assert.equal(calls[n].responseFormat, 'json')
    assert.equal(out.taskList, undefined)
    assert.equal(out.text, 'Unrelated chat.')
  }
  assert.deepEqual(s.all('tasks'), before)
  assert.deepEqual(reads, [])
})

test('why, what next and start it stay bound to the inspected position without copying mail into chat', async (t) => {
  const { s, items, send, selection, calls, reads } = await fixture(t)
  const list = await send('What have you already picked up that I need to deal with?')
  selection.view = 'next'
  const first = await send('Which one would you tackle first and why?')
  assert.equal(first.taskFocus?.id, items[0].task.id)
  assert.match(first.text, /important/)
  assert.equal(first.taskListOrigin, list.id)
  const details = await send('Why did you flag #2?')
  assert.equal(details.taskListOrigin, list.id)
  assert.deepEqual(details.taskFocus, { ...list.taskList!.rows[1], position: 2 })
  assert.equal(details.command, true)
  assert.equal(details.sources, undefined)
  assert.equal(calls.length, 2)
  assert.doesNotMatch(JSON.stringify([details, calls]), /mail-2|Cedar|Casey|confirm the details/)
  assert.deepEqual(reads, [])
  selection.actions = ['start']
  selection.changes = [{ id: '2', action: 'start' }]
  const result = await send('Go ahead and start it')
  assert.deepEqual(result.plan, [items[1].task.id])
  assert.deepEqual(reads, [items[1].row.id])
  assert.equal(s.all('jobs').filter((j) => j.task).length, 1)
})

test('losing a focused message or its source while the model selects an action invalidates the reference', async (t) => {
  const { s, kit, send, selection, reads } = await fixture(t)
  selection.actions = ['start']
  selection.changes = [{ id: '2', action: 'start' }]
  for (const remove of [true, false]) {
    await send('Show my suggested tasks')
    await send('What is the first one about?')
    const focus = await send('What did they ask for on the second one?')
    selection.duringEdit = () => {
      if (remove) s.remove('messages', focus.id)
      else kit.list = () => []
    }
    const result = await send('Start it')
    assert.match(result.text, /changed/)
    assert.equal(result.plan, undefined)
    assert.deepEqual(reads, [])
    assert.ok(s.all('jobs').every((j) => !j.task))
  }
})

test('task views use workspace dates, real statuses and current channel only', (t) => {
  const s = workspace(t)
  s.meta('preferences', { ...s.settings, timezone: 'Australia/Melbourne', history: true })
  const now = Date.parse('2026-12-17T00:15:00+11:00')
  const j = job(s, 'list my tasks')
  const { task } = suggestedTask(s, 1)
  const later = newTask(s, { channel, text: 'Book a cabin' }, 'later')
  const old = newTask(s, { channel, text: 'Buy boots' }, 'later')
  const draft = newTask(s, { channel, text: 'Check response' }, 'input')
  const done = newTask(s, { channel, text: 'Finish setup' }, 'done')
  newTask(s, { channel, text: 'Lost' }, 'archived')
  newTask(s, { channel: addChannel(s).id, text: 'Other' }, 'later')
  const schedule = newTask(s, { channel, text: 'Routine' }, 'done')
  s.patch('tasks', schedule.id, { routine: 'weekly' })
  s.patch('tasks', later.id, { due: '2026-12-17' })
  s.patch('tasks', old.id, { due: '2026-12-16' })
  s.patch('tasks', draft.id, { due: '2026-12-16T13:05:00Z' })
  const view = (name: TaskView) =>
    taskPage(s, { list: () => [mailAccount] }, j, name, undefined, now).taskList?.rows.map((r) => r.id)
  assert.deepEqual(view('important'), [task.id])
  assert.deepEqual(view('suggested'), [task.id])
  assert.deepEqual(view('done'), [done.id])
  assert.deepEqual(view('later'), [old.id, later.id])
  assert.deepEqual(view('today'), [draft.id, later.id])
  assert.deepEqual(view('overdue'), [draft.id, old.id])
  assert.deepEqual(view('review'), [draft.id])
  assert.deepEqual(view('open'), [task.id, draft.id, old.id, later.id])
})

test('paging is bounded, restarts on reorder and refuses replay of a stale button', async (t) => {
  const { s, kit, send, items, selection } = await fixture(t, 9)
  const first = await send('suggested tasks?')
  assert.equal(first.taskList?.rows.length, 6)
  assert.equal(first.taskList?.total, 9)
  const next = nextTaskPage(s, kit, first.id)
  assert.deepEqual(
    next.taskList?.rows.map((r) => r.id),
    items.slice(6).map((i) => i.task.id),
  )
  assert.throws(() => nextTaskPage(s, kit, first.id))
  assert.throws(() => nextTaskPage(s, kit, next.id))
  const again = await send('Show my suggested tasks')
  s.patch('tasks', items[8].task.id, { priority: true, due: '2026-12-16' })
  selection.view = 'more'
  const changed = await send('Show more')
  assert.notEqual(changed.taskList?.digest, again.taskList?.digest)
  assert.match(changed.text, /changed/)
  assert.equal(changed.taskList?.rows[0].id, items[8].task.id)
  assert.equal(changed.taskList?.offset, 0)
  const last = await send('And the rest?')
  assert.equal(last.taskList?.offset, 6)
  assert.equal(last.taskList?.rows.length, 3)
  assert.match((await send('Show more')).text, /last page/)
})

test('disconnects, disabled sent mail and Inbox Done remove suggestions, including mixed groups', async (t) => {
  const { s, kit, send, items, selection } = await fixture(t)
  const [a, b, c] = items
  s.patch('tasks', a.task.id, { finding: { ...a.task.finding!, sources: [a.row, c.row] } })
  s.patch('tasks', b.task.id, {
    finding: { ...b.task.finding!, evidence: b.task.finding!.evidence!.map((e) => ({ ...e, outgoing: true })) },
  })
  kit.recent = async () => ({ items: [c.row], errors: [], truncated: false })
  const inbox = new Inbox(s, kit)
  const view = await inbox.list()
  inbox.mark([view.rows[0].key], true)
  const hidden = await send('Show my suggested tasks')
  assert.equal(hidden.taskList?.total, 0)
  s.meta('preferences', { ...s.settings, sentMailBriefs: true })
  const sent = await send('Show my suggested tasks')
  assert.deepEqual(
    sent.taskList?.rows.map((r) => r.id),
    [b.task.id],
  )
  selection.beforeCall = () => {
    kit.list = () => []
  }
  assert.equal((await send('Show my suggested tasks')).taskList?.total, 0)
})

test('only fresh typed local requests can publish a list', async (t) => {
  const { s, send, calls, selection } = await fixture(t)
  assert.equal((await send('Show my suggested tasks', false)).taskList, undefined)
  for (const q of [
    'How do I list tasks?',
    'Explain “show my tasks”',
    'Suggest tasks for a picnic',
    'What is a schedule?',
  ])
    assert.equal((await send(q)).taskList, undefined)
  assert.ok(calls.every((c) => !c.tools?.some((t) => t.definition.name === 'list_tasks')))
  selection.beforeCall = () => {
    s.addMessage({ channel, role: 'user', text: 'Wait!' })
  }
  assert.equal((await send('Show my suggested tasks')).taskList, undefined)
  selection.beforeCall = () => {
    s.meta('preferences', { ...s.settings, model: { provider: 'codex', model: '' } })
  }
  assert.equal((await send('Show my suggested tasks')).taskList, undefined)
  const start = calls.length
  assert.equal((await send('Show my suggested tasks')).taskList, undefined)
  assert.ok(calls.slice(start).every((c) => !c.tools))
})

test('numbered edits bind before filtering and reject a different row, operation or omitted item', async (t) => {
  const { s, send, items, calls, selection } = await fixture(t)
  const before = s.all('tasks')
  await send('Show my suggested tasks')
  let start = calls.length
  for (const changes of [
    [{ id: '1', action: 'complete' }],
    [{ id: '2', action: 'start' }],
    [{ id: items[1].task.id, action: 'complete' }],
    [
      { id: '2', action: 'complete' },
      { id: '1', action: 'complete' },
    ],
  ]) {
    selection.changes = changes
    const out = await send('Mark #2 done')
    assert.match(out.text, /unchanged/)
    assert.equal(out.plan, undefined)
    assert.deepEqual(s.all('tasks'), before)
    const model = calls.slice(start)
    assert.equal(model.length, 2)
    assert.doesNotMatch(JSON.stringify(model), /Oriole|Cedar|Alpine|Casey|Fixture inbox|mail-1/)
    assert.match(JSON.stringify(model[1].tools?.[0].definition), /"enum":\["2"\]/)
    start = calls.length
  }
  selection.changes = [{ id: '2', action: 'complete' }]
  selection.skip = true
  assert.match((await send('Mark #2 and #3 done')).text, /unchanged/)
  assert.deepEqual(s.all('tasks'), before)
  s.patch('tasks', items[0].task.id, { status: 'done' })
  const out = await send('Mark the second one done')
  assert.deepEqual(out.plan, [items[1].task.id])
  assert.equal(s.need('tasks', items[1].task.id).status, 'done')
  assert.equal(s.need('tasks', items[2].task.id).status, 'suggested')
  assert.equal(s.all('approvals').length, 0)
})

test('references cannot select an earlier bullet list or turn a question, unrelated subject or negation into edits', async (t) => {
  const { s, send, calls, items, reads } = await fixture(t)
  const before = s.all('tasks')
  s.addMessage({ channel, role: 'assistant', text: '- Old one\n- Old two' })
  for (const q of [
    'Is the second task done?',
    'start it',
    'mark both done',
    'Save #8 for later',
    'mark #2 or #3 done',
    'Do not start the second one',
    'I have nearly finished the first one',
    'I wish I had done #2',
    'Start the second chapter of my book',
    'I finished the first chapter',
    'start chapter #2',
    'Please mark these invoices done',
    'Send a reply to #2',
    'Mark #1 through #3 done',
    'I completed task 2 in the tutorial',
    'save the first two for later',
  ]) {
    await send('Show my suggested tasks')
    const n = calls.length
    await send(q)
    assert.ok(
      calls.slice(n).every((c) => !c.tools),
      q,
    )
    assert.deepEqual(s.all('tasks'), before, q)
    assert.deepEqual(reads, [])
  }
  assert.equal(s.need('tasks', items[1].task.id).status, 'suggested')
})

test('repeated intents still require one matching change for every selected row and no mixed actions', async (t) => {
  const { s, send, items, calls, selection, reads } = await fixture(t, 6)
  const list = await send('Show my suggested tasks')
  const before = s.all('tasks')
  const n = calls.length
  selection.actions = ['complete', 'complete', 'save']
  const mixed = await send('Mark #1 done and save #2 for later')
  assert.match(mixed.text, /one kind of change/)
  assert.equal(calls.length, n + 1)
  assert.equal(calls.at(-1)?.tools, undefined)
  assert.deepEqual(s.all('tasks'), before)
  selection.actions = ['complete', 'complete']
  selection.changes = [
    { id: '1', action: 'complete' },
    { id: '1', action: 'complete' },
  ]
  const duplicate = await send('Mark #1 and #2 done')
  assert.match(duplicate.text, /unchanged/)
  assert.deepEqual(s.all('tasks'), before)
  selection.actions = Array(6).fill('complete')
  selection.changes = items.map((_, i) => ({ id: String(i + 1), action: 'complete' }))
  const result = await send('Mark all of them done')
  assert.deepEqual(
    result.plan,
    list.taskList?.rows.map((r) => r.id),
  )
  assert.ok(items.every(({ task }) => s.need('tasks', task.id).status === 'done'))
  assert.deepEqual(reads, [])
  assert.equal(s.all('approvals').length, 0)
})

test('a request for both suggestions updates exactly those two and saves no old prose', async (t) => {
  const { s, send, selection, items } = await fixture(t, 2)
  s.addMessage({ channel, role: 'assistant', text: '- Old one\n- Old two' })
  const count = s.all('tasks').length
  await send('suggested tasks?')
  selection.actions = ['save']
  selection.changes = [
    { id: '1', action: 'save' },
    { id: '2', action: 'save' },
  ]
  const saved = await send('Save both for later')
  assert.deepEqual(
    saved.plan,
    items.map((i) => i.task.id),
  )
  assert.ok(items.every((i) => s.need('tasks', i.task.id).status === 'later'))
  assert.equal(s.all('tasks').length, count)
  assert.equal(s.all('jobs').filter((j) => j.task).length, 0)
})

test('a selected task moving, disappearing, changing, losing access or being superseded mid-call aborts the edit', async (t) => {
  const { s, send, selection, items, kit } = await fixture(t)
  const original = s.need('tasks', items[1].task.id)
  const elsewhere = addChannel(s).id
  for (const change of [
    () => s.patch('tasks', original.id, { channel: elsewhere }),
    () => s.remove('tasks', original.id),
    () => s.patch('tasks', original.id, { title: 'Changed' }),
    () => {
      kit.list = () => []
    },
    () => s.addMessage({ channel, role: 'user', text: 'Wait' }),
  ]) {
    kit.list = () => [mailAccount]
    s.put('tasks', original)
    await send('Show my suggested tasks')
    selection.duringEdit = change
    const out = await send('Mark #2 done')
    assert.match(out.text, /changed/)
    assert.equal(out.plan, undefined)
    assert.ok(s.all('tasks').every((t) => t.status !== 'done'))
  }
})

test('start targets the original source only and a held change blocks the same request', async (t) => {
  const { s, send, selection, items, reads } = await fixture(t)
  const { task, row } = items[1]
  selection.actions = ['start']
  selection.changes = [{ id: '2', action: 'start' }]
  s.patch('tasks', task.id, { finding: { ...task.finding!, needsCheck: { source: row, thread: 'newer' } } })
  await send('Show my suggested tasks')
  assert.match((await send('Start the second one')).text, /Open the task/)
  assert.deepEqual(reads, [])
  s.patch('tasks', task.id, { finding: task.finding })
  await send('Show my suggested tasks')
  const out = await send('Draft a reply to the second one')
  assert.deepEqual(out.plan, [task.id])
  const queued = s.all('jobs').filter((j) => j.task)
  assert.equal(queued.length, 1)
  assert.equal(queued[0].compose.text, task.prompt)
  assert.equal(queued[0].compose.sourceId, row.id)
  assert.deepEqual(reads, [row.id])
  assert.equal(
    s.all('approvals').some((a) => a.state === 'approved'),
    false,
  )
})

test('an unrelated activity rules out a priority list even if the model recommends a view', async (t) => {
  const { s, send, selection, reads, calls } = await fixture(t)
  s.meta('preferences', { ...s.settings, model: { provider: 'openai', model: 'fixture' } })
  selection.view = 'next'
  selection.intent = 'recommend'
  selection.topic = 'moving house'
  assert.equal((await send('What’s the most urgent part of moving house?')).taskList, undefined)
  assert.match(calls[0].system, /extract topic/)
  selection.view = 'open'
  selection.intent = 'list'
  assert.equal((await send('Show my tasks')).taskList?.total, 3)
  selection.view = 'next'
  selection.intent = 'recommend'
  const changedTopic = await send('What’s the most urgent part of moving house?')
  assert.equal(changedTopic.taskFocus, undefined)
  assert.equal(changedTopic.taskStartOffered, undefined)
  assert.equal(changedTopic.text, 'Unrelated chat.')
  assert.deepEqual(reads, [])
})

test('catch-up cannot bury a new decision below a full page of stale and held suggestions', async (t) => {
  const { s, items, selection, send, reads } = await fixture(t, 9)
  const now = Date.now()
  for (const [n, { task, row }] of items.entries()) {
    const f = task.finding!
    const old = n < 6
    s.put('tasks', {
      ...task,
      priority: old,
      due: undefined,
      updatedAt: now + (old ? 100 : 0) - n,
      finding: {
        ...f,
        observedAt: now - (old ? 7 * 86_400_000 : 1000 * n),
        kind: n === 8 ? 'decision' : n === 6 ? 'waiting' : 'request',
        ...(n < 3 && { needsCheck: { source: row, thread: 'pending' } }),
      },
    })
  }
  const before = s.all('tasks')
  selection.view = 'next'
  selection.intent = 'recommend'
  const out = await send('What should I do first?')
  assert.equal(out.taskList?.total, 9)
  assert.equal(out.taskFocus?.id, items[8].task.id)
  assert.equal(out.taskFocus?.position, 1)
  assert.match(out.text, /asks for a decision/)
  assert.equal(out.taskList?.rows[1].id, items[7].task.id)
  assert.deepEqual(s.all('tasks'), before)
  assert.deepEqual(reads, [])
})

test('an explicit list preserves numbers when its best available task is not the first', async (t) => {
  const { s, items, send, selection, reads } = await fixture(t)
  const [a, b, c] = items
  s.patch('tasks', a.task.id, { finding: { ...a.task.finding!, needsCheck: { source: a.row, thread: 'newer' } } })
  s.patch('tasks', b.task.id, { finding: { ...b.task.finding!, kind: 'waiting' } })
  const list = await send('Show my suggested tasks')
  assert.equal(list.taskList?.rows[0].id, a.task.id)
  selection.view = 'next'
  const pick = await send('Which of these should I tackle first?')
  assert.deepEqual(pick.taskFocus, { ...list.taskList!.rows[2], position: 3 })
  assert.match(pick.text, /#3/)
  selection.actions = ['start']
  selection.changes = [{ id: '3', action: 'start' }]
  assert.deepEqual((await send('Go for it')).plan, [c.task.id])
  assert.deepEqual(reads, [c.row.id])
})

test('a short acceptance starts only the offered task once, using structured arguments on local OpenAI', async (t) => {
  const { s, send, items, selection, reads, calls } = await fixture(t)
  s.meta('preferences', { ...s.settings, model: { provider: 'openai', model: 'fixture' } })
  selection.actions = ['start']
  selection.changes = [{ id: '2', action: 'start' }]
  await send('Show my suggested tasks')
  const offer = await send('What did they ask on #2?')
  assert.equal(offer.taskStartOffered, true)
  const before = calls.length
  const out = await send('Yes please!')
  assert.deepEqual(out.plan, [items[1].task.id])
  assert.equal(calls[before + 1].responseFormat, 'json')
  assert.equal(calls[before + 1].tools, undefined)
  assert.doesNotMatch(JSON.stringify(calls.slice(before, before + 2)), /Casey|Cedar|mail-2|Fixture inbox/)
  assert.deepEqual(reads, [items[1].row.id])
  await send('Go for it')
  assert.deepEqual(reads, [items[1].row.id])
  assert.equal(
    s.all('approvals').some((a) => a.state === 'approved'),
    false,
  )
})

test('bare assent needs an immediate, unedited, unexpired offer with a current revision', async (t) => {
  const { s, send, selection, items, reads } = await fixture(t)
  selection.actions = ['start']
  selection.changes = [{ id: '2', action: 'start' }]
  for (const what of ['list', 'edited', 'expired', 'unrelated', 'please', 'changed', 'expired during selection']) {
    await send('Show my suggested tasks')
    if (what !== 'list') {
      const focus = await send('Why did you pick #2?')
      const expire = () => s.put('messages', { ...focus, createdAt: Date.now() - 601_000 })
      if (what === 'edited') s.patch('messages', focus.id, { edited: true })
      if (what === 'expired') expire()
      if (what === 'expired during selection') selection.duringEdit = expire
      if (what === 'unrelated')
        s.addMessage({ channel, role: 'assistant', text: 'Can I help with something else?' })
      if (what === 'changed') s.patch('tasks', items[1].task.id, { title: 'New work' })
    }
    await send(what === 'please' ? 'Please' : what === 'expired' ? 'Do it' : 'Yes please')
    assert.equal(
      s.all('jobs').some((j) => j.task),
      false,
      what,
    )
    assert.deepEqual(reads, [], what)
  }
})

test('multi-start uses the original positions, sources and prompts for each independent task', async (t) => {
  const { s, send, selection, items, reads } = await fixture(t)
  selection.scope = 'selected'
  selection.actions = ['start', 'start']
  selection.changes = [
    { id: '1', action: 'start' },
    { id: '3', action: 'start' },
  ]
  await send('Show my suggested tasks')
  const out = await send('Can you draft replies to #1 and #3 for me?')
  assert.deepEqual(out.plan, [items[0].task.id, items[2].task.id])
  const queued = s.all('jobs').filter((j) => j.task)
  assert.deepEqual(
    queued.map((j) => [j.task, j.compose.sourceId, j.compose.text]),
    [items[0], items[2]].map(({ task, row }) => [task.id, row.id, task.prompt]),
  )
  assert.deepEqual(reads.toSorted(), [items[0].row.id, items[2].row.id])
  assert.equal(s.need('tasks', items[1].task.id).status, 'suggested')
  assert.equal(
    s.all('approvals').some((a) => a.state === 'approved'),
    false,
  )
})

test('overlap, stale sources, missing or duplicated positions cannot queue even the first start', async (t) => {
  const { s, send, selection, items, reads, kit } = await fixture(t, 4)
  const first = items[0].task,
    second = items[1].task
  const a = { id: '1', action: 'start' },
    b = { id: '2', action: 'start' }
  selection.actions = ['start']
  for (const issue of ['partial', 'repeat', 'wrong', 'overlap', 'source', 'held', 'limit', 'revoked']) {
    s.put('tasks', second)
    selection.changes =
      issue === 'partial' ? [a] : issue === 'repeat' ? [a, a] : issue === 'wrong' ? [a, { ...b, id: '3' }] : [a, b]
    if (issue === 'overlap')
      s.patch('tasks', second.id, { finding: { ...second.finding!, threads: first.finding!.threads } })
    if (issue === 'source') s.patch('tasks', second.id, { sourceId: first.sourceId })
    if (issue === 'held')
      s.patch('tasks', second.id, {
        finding: { ...second.finding!, needsCheck: { thread: 'new', source: items[1].row } },
      })
    if (issue === 'revoked')
      selection.duringEdit = () => {
        kit.list = () => []
      }
    await send('Show my suggested tasks')
    const before = s.all('tasks')
    const result = await send(issue === 'limit' ? 'Start 1, 2, 3 and 4' : 'Start items 1 and 2')
    assert.doesNotMatch(result.text, /Started/, issue)
    assert.deepEqual(s.all('tasks'), before, issue)
    assert.deepEqual(reads, [], issue)
    assert.equal(s.all('jobs').filter((j) => j.task).length, 0, issue)
  }
})

test('ranges, deferrals, conditional and negative starts cannot be converted into immediate work', async (t) => {
  const { s, send, selection, reads } = await fixture(t)
  selection.scope = 'selected'
  selection.actions = ['start']
  selection.changes = [{ id: '1', action: 'start' }]
  const before = s.all('tasks')
  for (const text of [
    'Start it tomorrow',
    'Do #1 on Monday',
    'Start #1 at 3 pm',
    'If possible, start #1',
    'I don’t want you to start #1',
    'I wouldn’t start #1',
    'Start #1 after lunch',
    'Start #1 to #3',
    'Start #1-3',
    'Start #1 and 2 when ready',
    'Start 2 and #1 after lunch',
    'Start #1 / 2',
    'Please handle #1 later',
  ]) {
    await send('Show my suggested tasks')
    await send('Tell me about #1')
    const r = await send(text)
    assert.doesNotMatch(r.text, /Started/, text)
    assert.equal(r.taskStartOffered, undefined, text)
    assert.deepEqual(s.all('tasks'), before, text)
    assert.deepEqual(reads, [], text)
  }
})

test('bare and mixed enumeration select all rows and an informal completion requires selected scope', async (t) => {
  const { s, send, items, selection } = await fixture(t)
  await send('Show my suggested tasks')
  selection.changes = [
    { id: '1', action: 'complete' },
    { id: '2', action: 'complete' },
  ]
  assert.deepEqual(
    (await send('Mark #1 and 2 done please')).plan,
    items.slice(0, 2).map((i) => i.task.id),
  )
  selection.changes = [{ id: '3', action: 'complete' }]
  assert.equal((await send('I finished step #3 of the tutorial')).plan, undefined)
  assert.equal(s.need('tasks', items[2].task.id).status, 'suggested')
  selection.scope = 'selected'
  assert.deepEqual((await send('The third one is sorted')).plan, [items[2].task.id])
})

test('a failed argument format can switch once, with access rechecked before any retry', async (t) => {
  const { s, kit, send, selection, items, reads, calls } = await fixture(t)
  s.meta('preferences', { ...s.settings, model: { provider: 'openai', model: 'fixture' } })
  for (const failure of ['refusal', 'wrong', 'stale', 'bad json', 'truncated', 'malformed']) {
    await send('Show my suggested tasks')
    const before = calls.length
    selection.structured =
      failure === 'refusal'
        ? '{}'
        : failure === 'wrong'
          ? '{"changes":[{"id":"1","action":"complete"}]}'
          : '{"changes":'
    selection.duringSelection = () => {
      if (failure === 'stale') kit.list = () => []
      if (failure === 'truncated') throw new ModelOutputLimit('Incomplete')
      if (failure === 'malformed') throw new InvalidModelJson('Incomplete')
    }
    const out = await send('Mark #2 done')
    const retry = ['bad json', 'truncated', 'malformed'].includes(failure)
    assert.equal(calls.length - before, retry ? 3 : 2, failure)
    assert.equal(s.need('tasks', items[1].task.id).status, retry ? 'done' : 'suggested', failure)
    assert.equal(s.need('tasks', items[0].task.id).status, 'suggested')
    if (retry) assert.deepEqual(out.plan, [items[1].task.id])
    kit.list = () => [mailAccount]
    s.put('tasks', items[1].task)
  }
  assert.deepEqual(reads, [])
})
