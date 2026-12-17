import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { mainId as channel } from '../shared/app.ts'
import type { Connector, SourceItem } from '../shared/connectors.ts'
import { createRoutine, enqueue, newTask } from '../server/intent.ts'
import { streamModel } from '../server/providers/index.ts'
import { decide } from '../server/reviews.ts'
import { checkWatches } from '../server/watches/index.ts'
import { watches } from '../server/watches/state.ts'
import { appFixture, folder, idle } from './harness.ts'
import { syntheticMcp } from './mcp-oauth-fixture.ts'
import { mailAccount, suggestedTask } from './task-list-fixture.ts'

// Only inference goes to a real loopback service. The workspace, mail, chat,
// issues, OAuth flow and MCP transport are disposable fixtures. No sends.
const name = process.env.OPENDAWN_TEST_AGENT_MODEL
const options = { skip: !name, timeout: 240_000 }
const account: Connector = {
  id: 'example',
  name: 'Mail',
  createdAt: '2026-01-01',
  kind: 'google',
  sources: ['mail'],
  google: { services: ['gmail'] },
  actions: [],
}

function row(
  id: string,
  threadId: string,
  age: number,
  title: string,
  snippet: string,
  person: string,
  body = snippet,
): SourceItem {
  return {
    id,
    threadId,
    kind: 'mail',
    connectorId: account.id,
    source: 'Example',
    date: new Date(Date.now() - age * 60_000).toISOString(),
    from: person + ' <' + person.toLowerCase() + '@example.org>',
    title,
    snippet,
    body,
  }
}

async function local(t: TestContext, omitTaskCalls = false) {
  const app = await appFixture(t, async function* (request) {
    if (omitTaskCalls && request.tools?.some((t) => ['save_tasks', 'update_tasks'].includes(t.definition.name))) {
      yield 'Already done.'
      return
    }
    yield* streamModel(request)
  })
  const { store: s, worker: w } = app
  const model = { provider: 'openai' as const, model: name! }
  s.meta('preferences', { ...s.settings, timezone: 'Australia/Melbourne', prepare: true, model })
  const p = syntheticMcp()
  t.after(p.restore)
  async function run(id: string) {
    w.kick()
    await idle(s, 120_000)
    const message = s.need('messages', id)
    assert.equal(message.status, 'done', message.error)
    return message
  }
  const send = (text: string) =>
    run(enqueue(s, { channel, text }, { desktopChat: true, chatConnections: () => w.kit.list() }).id)
  return { ...app, s, w, kit: w.kit, p, run, send }
}

test('local model opens the selected file to answer a question beyond its search preview', options, async (t) => {
  const { s, send, kit, calls } = await local(t)
  const path = folder(t)
  writeFileSync(join(path, 'notes.md'), '# Quokka\n' + 'x'.repeat(400) + ' Reviewed by Morgan. Ticket CI-71.')
  const files = kit.connectFolder(path)
  const search = t.mock.method(kit, 'search')
  const detail = t.mock.method(kit, 'detail')
  const m = await send(
    'Find Quokka in my local files in ' +
      files.name +
      ', then open the most relevant file and tell me who reviewed it.',
  )
  assert.equal(s.jobForMessage(m.id)?.pluginScope?.kind, 'tools')
  assert.equal(search.mock.callCount(), 1)
  assert.equal(detail.mock.callCount(), 1)
  assert.doesNotMatch(JSON.stringify(calls[0].messages), /Morgan/)
  assert.match(JSON.stringify(calls.at(-1)!.messages), /Reviewed by Morgan/)
  assert.match(m.text, /Morgan/)
  assert.equal(m.sources?.length, 1)
  assert.equal(m.sourceWarning, undefined)
  assert.deepEqual(s.all('approvals'), [])
})

test(
  'local model separates an unrelated urgent question from accepting a suggested preparation',
  options,
  async (t) => {
    const { s, send, kit, w } = await local(t)
    const items = [1, 2, 3].map((n) => suggestedTask(s, n))
    const reads: string[] = []
    kit.list = () => [mailAccount]
    kit.detail = async (id) => {
      reads.push(id)
      return items.find((i) => i.row.id === id)!.row
    }
    kit.recent = kit.search = async () => {
      throw Error('No general inbox reads on these turns')
    }
    const stream = w.stream
    w.stream = async function* (request) {
      if (request.jsonSchema || request.tools) yield* stream(request)
      else yield 'Ordinary answer.'
    }
    const advice = await send('What’s the most urgent part of moving house?')
    assert.equal(advice.taskList, undefined)
    assert.equal(advice.text, 'Ordinary answer.')
    assert.equal((await send('Show my open tasks')).taskList?.total, 3)
    const changedTopic = await send('What’s the most urgent part of moving house?')
    assert.equal(changedTopic.taskFocus, undefined, changedTopic.text)
    assert.equal(changedTopic.text, 'Ordinary answer.')
    w.stream = stream
    const list = await send('Show my suggested tasks')
    assert.equal(list.taskList?.total, 3)
    const offer = await send('Which one should I do first?')
    assert.equal(offer.taskStartOffered, true, offer.text)
    const started = await send('Yes please!')
    assert.deepEqual(started.plan, [items[0].task.id], started.text)
    assert.deepEqual(reads, [items[0].row.id])
    assert.ok(s.all('approvals').every((a) => a.state !== 'approved'))
  },
)

test('local model queues only two independent drafts and respects a deferred start', options, async (t) => {
  const { s, send, kit } = await local(t)
  const items = [1, 2, 3].map((n) => suggestedTask(s, n))
  const reads: string[] = []
  kit.list = () => [mailAccount]
  kit.detail = async (id) => {
    reads.push(id)
    return items.find((i) => i.row.id === id)!.row
  }
  kit.recent = async () => {
    throw new Error('No general mailbox access')
  }
  const pick = await send('What’s most urgent right now?')
  assert.equal(pick.taskFocus?.id, items[0].task.id, pick.text)
  const later = await send('Start it tomorrow')
  assert.match(later.text, /later|unchanged/)
  assert.deepEqual(reads, [])
  const result = await send('Could you draft replies to #1 and #3 for me?')
  assert.deepEqual(result.plan?.toSorted(), [items[0].task.id, items[2].task.id].sort(), result.text)
  assert.deepEqual(reads.toSorted(), [items[0].row.id, items[2].row.id])
  assert.equal(s.need('tasks', items[1].task.id).status, 'suggested')
  assert.equal(s.all('approvals').length, 2)
  assert.ok(s.all('approvals').every((a) => a.state === 'pending'))
})

test('local model distinguishes a first priority, task counts and requests for new ideas', options, async (t) => {
  const { s, send, kit, calls, w } = await local(t)
  const items = [1, 2, 3].map((n) => suggestedTask(s, n))
  const before = s.all('tasks')
  kit.list = () => [mailAccount]
  kit.recent = kit.detail = async () => {
    throw Error('No inbox access for task questions.')
  }
  const pick = await send('What should I do first?')
  assert.equal(pick.taskFocus?.id, items[0].task.id, pick.text)
  assert.equal(pick.taskList?.total, 3)
  const count = await send('How many tasks do I have?')
  assert.equal(count.taskList?.total, 3, count.text)
  const pending = await send('What do I still need to action?')
  assert.equal(pending.taskList?.total, 3, pending.text)
  assert.doesNotMatch(JSON.stringify(calls), /Oriole|Cedar|Alpine|Casey|mail-1/)
  const mixed = await send('Mark #1 done and save #2 for later')
  assert.equal(mixed.plan, undefined, mixed.text)
  assert.deepEqual(s.all('tasks'), before)
  const completed = await send('Mark #1 and #2 done')
  assert.deepEqual(
    completed.plan,
    items.slice(0, 2).map(({ task }) => task.id),
    completed.text,
  )
  assert.equal(s.need('tasks', items[2].task.id).status, 'suggested')
  const after = s.all('tasks')
  // Keep real selection, without spending time generating unrelated answers.
  const stream = w.stream
  w.stream = async function* (request) {
    if (request.jsonSchema || request.tools) yield* stream(request)
    else yield 'Ordinary answer.'
  }
  for (const question of [
    'Can you suggest a few tasks for my new employee?',
    'What should I do first to repair my tap?',
    'How many tasks can a CPU run at once?',
  ]) {
    const answer = await send(question)
    assert.equal(answer.taskList, undefined, question)
    assert.equal(answer.taskFocus, undefined, question)
  }
  assert.deepEqual(s.all('tasks'), after)
  assert.equal(s.all('approvals').length, 0)
})

test(
  'local model retrieves real suggestions, saves by position and prepares only the requested reply',
  options,
  async (t) => {
    const { s, send, kit, calls } = await local(t)
    const items = [1, 2, 3].map((n) => suggestedTask(s, n))
    const reads: string[] = []
    kit.list = () => [mailAccount]
    kit.detail = async (id) => {
      reads.push(id)
      return items.find((i) => i.row.id === id)!.row
    }
    kit.recent = async () => {
      throw Error('Listing tasks must not read the inbox.')
    }
    for (const text of [
      'suggested tasks?',
      'What have you already picked up that I need to deal with?',
      'What needs my attention?',
    ]) {
      const list = await send(text)
      assert.deepEqual(
        list.taskList?.rows.map((r) => r.id),
        items.map((i) => i.task.id),
        list.text,
      )
    }
    const next = await send('What should I do first?')
    assert.equal(next.taskFocus?.id, items[0].task.id, next.text)
    const why = await send('Why did you flag #2?')
    assert.equal(why.taskFocus?.id, items[1].task.id, why.text)
    assert.doesNotMatch(JSON.stringify([calls, next, why]), /Cedar|Oriole|Alpine|Casey/)
    const update = await send('Save the first and third for later')
    assert.deepEqual(update.plan, [items[0].task.id, items[2].task.id], update.text)
    assert.deepEqual(reads, [])
    const out = await send('Draft a reply to the second one')
    assert.deepEqual(out.plan, [items[1].task.id], out.text)
    assert.deepEqual(reads, [items[1].row.id])
    assert.equal(
      s.all('approvals').some((a) => a.state === 'approved'),
      false,
    )
  },
)

for (const missing of [false, true])
  test(
    'local model saves a suggested list and completes only the named task in place' +
      (missing ? ' after omitted native calls' : ''),
    options,
    async (t) => {
      const { s, send, calls } = await local(t, missing)
      const before = s.all('tasks').length
      s.addMessage({ channel, role: 'user', text: 'suggested tasks?' })
      s.addMessage({
        channel,
        role: 'assistant',
        text: [
          'Here are three tasks for today:',
          '* **Review inventory**: Check the stock levels.',
          '* **Complete the intake form**: Submit it before lunch.',
          '* **Confirm dinner**: Check the reservation.',
        ].join('\n'),
      })
      const saved = await send('make the tasks')
      assert.equal(saved.plan?.length, 3, saved.text)
      const tasks = () => saved.plan!.map((id) => s.need('tasks', id))
      assert.ok(tasks().every((task) => task.status === 'later'))
      const form = tasks().find((task) => /intake form/i.test(task.title))!
      assert.ok(form)
      const update = await send('i completed the intake form')
      assert.deepEqual(update.plan, [form.id], update.text)
      for (const task of tasks()) assert.equal(task.status, task.id === form.id ? 'done' : 'later')
      assert.equal(s.all('tasks').length, before + 3)
      assert.equal(s.all('approvals').length, 0)
      if (missing) {
        assert.equal(calls.filter((r) => r.responseFormat === 'json').length, 2)
        assert.doesNotMatch([saved.text, update.text].join(' '), /Already done/)
      }
    },
  )

test('local model distinguishes partial progress, questions and informal completion', options, async (t) => {
  const { s, send, calls } = await local(t)
  const saved = (text: string) => s.need('tasks', newTask(s, { channel, text }, 'later').id)
  const form = saved('Complete the intake form')
  const other = saved('Confirm dinner')
  for (const text of [
    'I didn’t get around to the intake form.',
    'The intake form is almost done.',
    'Does that mean the intake form is done?',
  ]) {
    const answer = await send(text)
    assert.equal(answer.plan, undefined)
    assert.equal(calls.at(-1)?.tools, undefined)
    assert.deepEqual(s.need('tasks', form.id), form)
  }
  const answer = await send('I took care of the intake form.')
  assert.deepEqual(answer.plan, [form.id], answer.text)
  assert.equal(s.need('tasks', form.id).status, 'done')
  assert.deepEqual(s.need('tasks', other.id), other)
  assert.equal(s.all('approvals').length, 0)
})

test('local model checks Reminders without altering the previous email schedule', options, async (t) => {
  const { s, kit, send, calls } = await local(t)
  const before = s.all('tasks').length
  const response = await send('please check my emails every 15 minutes and provide updates / suggest any tasks')
  const routine = s.need('routines', response.routine!)
  assert.deepEqual(routine.schedule, { type: 'interval', minutes: 15 })
  assert.ok(routine.enabled)
  const apple: Connector = {
    kind: 'apple',
    apple: 'reminders',
    appleStatus: 'connected',
    id: 'synthetic-reminders',
    name: 'Apple Reminders',
    sources: ['reminder'],
    actions: [],
    createdAt: '2026-01-01',
  }
  let reads = 0
  kit.list = () => []
  kit.recent = async (opts) => {
    assert.equal(opts?.connectorId, apple.id)
    assert.equal(opts?.kind, 'reminder')
    reads++
    return { items: [], errors: [], truncated: false }
  }
  const setup = await send('setup apple reminders for me')
  assert.match(setup.text, /Apple Reminders isn’t connected/)
  assert.equal(reads, 0)
  kit.list = () => [apple]
  const check = await send('i have apple reminders plugin connected test it pls')
  assert.match(check.text, /passed the read check.*no incomplete reminders.*read-only/)
  assert.equal(reads, 1)
  assert.deepEqual(s.need('routines', routine.id), routine)
  assert.equal(s.all('routines').length, 3)
  assert.equal(s.all('tasks').length, before)
  assert.equal(s.all('approvals').length, 0)
  assert.ok(calls.length >= 2)
  for (const call of calls) {
    assert.deepEqual(
      call.tools?.map((tool) => tool.definition.name),
      ['inspect_connection'],
    )
    assert.doesNotMatch(JSON.stringify(call), /synthetic-reminders|15 minutes/)
  }
})

test(
  'local model schedules an informal inbox request before reading mail and edits only the requested times',
  options,
  async (t) => {
    const { s, send, calls, w, kit, run } = await local(t)
    kit.list = () => [account]
    let reads = 0
    kit.recent = async (opts) => {
      assert.equal(opts?.kind, 'mail')
      reads++
      return { items: [], errors: [], truncated: false }
    }
    const active = await send(
      "Could you keep an eye on my inbox every 15 mins from 8 am to 10 pm on weekdays and only tell me if there's something I need to do?",
    )
    assert.ok(active.routine, active.text)
    const selected = () => s.need('routines', active.routine!)
    const days = [1, 2, 3, 4, 5]
    const window = { start: '08:00', end: '22:00' }
    assert.deepEqual(selected().schedule, { type: 'interval', minutes: 15, window, days })
    assert.deepEqual(
      calls[0].tools?.map((t) => t.definition.name),
      ['schedule_inbox_checks'],
    )
    assert.deepEqual(calls[0].tools?.[0].call, { purpose: 'triage' })
    const hourly = await send('Make it hourly')
    assert.equal(hourly.routine, active.routine, hourly.text)
    assert.deepEqual(selected().schedule, { type: 'interval', minutes: 60, window, days })
    const change = await send('Only from 9 am to 5 pm please')
    assert.equal(change.routine, active.routine, change.text)
    assert.deepEqual(selected().schedule, {
      type: 'interval',
      minutes: 60,
      window: { start: '09:00', end: '17:00' },
      days,
    })
    assert.equal(s.all('routines').length, 3)
    assert.equal(s.all('approvals').length, 0)
    assert.equal(reads, 0)
    const before = calls.length
    const empty = await run(w.runRoutine(selected(), true)!.id)
    assert.match(empty.text, /no new priority items/i)
    assert.equal(reads, 1)
    assert.equal(calls.length, before)
  },
)

test('local model completes a report and a separate unsent email from ordinary chat', options, async (t) => {
  const { s, run } = await local(t)
  const text =
    'Compare the courtyard and the library for our spring workshop. The courtyard fits everyone and includes lunch. The library is too small. Write a report and draft an email to team@example.org summarizing the recommendation.'
  const message = enqueue(s, { channel, text }, { desktopChat: true })
  const done = await run(message.id)
  assert.equal(done.goal?.phase, 'complete', done.goal?.detail)
  assert.equal(s.all('artifacts').length, 1)
  const reviews = s.all('approvals')
  assert.equal(reviews.length, 1)
  const [{ action, state }] = reviews
  assert.equal(state, 'pending')
  assert.ok(action.type === 'draft_email')
  assert.deepEqual(action.to, ['team@example.org'])
  assert.match(action.body, /courtyard/i)
})

test(
  'local model watches a selected Gmail conversation and proposes an unsent reply from metadata',
  options,
  async (t) => {
    const { s, kit, run, w, calls } = await local(t)
    s.meta('preferences', { ...s.settings, timezone: 'UTC', quietStart: '00:00', quietEnd: '00:00' })
    const anchor = row(
      'supplier',
      'A',
      30,
      'Cedar samples',
      'I will let you know when the samples are ready.',
      'Ana',
    )
    const rows = [anchor]
    kit.list = () => [account]
    kit.watchThread = async (source) => {
      assert.equal(source, anchor.id)
      return { items: rows.map(({ body: _, ...r }) => ({ ...r, sentByMe: false })), errors: [], truncated: false }
    }
    let bodyReads = 0
    kit.detail = async () => {
      bodyReads++
      throw new Error('A watch cannot read message bodies')
    }
    const request = enqueue(
      s,
      { channel, text: 'When the supplier replies, prepare a reply.', sourceId: anchor.id },
      { desktopChat: true },
    )
    const created = await run(request.id)
    assert.equal(watches(s)[0]?.status, 'watching', created.text)
    rows.unshift(
      row(
        'new',
        'A',
        -1,
        'Re: Cedar samples',
        'The Cedar samples are ready for pickup at our studio.',
        'Ana',
        'Hidden supplier body',
      ),
    )
    await checkWatches(s, kit, w.stream, new AbortController().signal, Date.now() + 16 * 60_000)
    const [watch] = watches(s)
    assert.equal(watch.status, 'completed', watch.diagnostic)
    const update = s.need('messages', watch.result!)
    assert.equal(update.sources?.[0].id, 'new')
    assert.ok(update.watchDraft && update.text.includes(update.watchDraft))
    assert.equal(bodyReads, 0)
    assert.doesNotMatch(JSON.stringify(calls), /Hidden supplier body/)
    assert.equal(s.all('approvals').length, 0)
    assert.equal(s.liveJobs().length, 0)
  },
)

test(
  'local model surfaces a blocker on first connection without a custom routine or a draft grant',
  options,
  async (t) => {
    const { s, kit, w, calls } = await local(t)
    // Allow the fixture to run at any wall-clock time. Keep both built-in
    // schedules untouched and leave automatic preparation off.
    s.meta('preferences', { ...s.settings, quietStart: '00:00', quietEnd: '00:00', prepare: false })
    const path = folder(t)
    for (let n = 0; n < 5; n++) {
      writeFileSync(
        join(path, n + '.eml'),
        [
          'From: ' + (n ? 'Receipts <receipts@example.org>' : 'Ana <ana@example.org>'),
          'To: Jordan <jordan@example.org>',
          'Date: ' + new Date(Date.now() - (6 - n) * 60_000).toUTCString(),
          'Message-ID: <print-' + n + '@example.org>',
          'Subject: ' + (n ? 'Receipt ' + n : 'Cedar print run on hold'),
          'Content-Type: text/plain; charset=utf-8',
          '',
          n
            ? 'Payment received. For your records only. No action required.'
            : 'The Cedar print run is on hold until you choose the finish. Can you confirm matte or gloss today?',
        ].join('\r\n'),
      )
    }
    const initial = s
      .all('routines')
      .map((r) => r.id)
      .sort()
    assert.deepEqual(initial, ['brief', 'checkin'])
    const connection = kit.connectFolder(path)
    w.tick()
    await idle(s, 120_000)
    const results = () => s.all('messages').filter((m) => m.routine === 'checkin' && !m.internal)
    const first = results()
    assert.equal(first.length, 1)
    const tasks = s.all('tasks').filter((task) => task.finding)
    assert.equal(tasks.length, 1)
    const [task] = tasks
    assert.equal(task.status, 'suggested')
    assert.equal(task.finding!.sources[0].connectorId, connection.id)
    assert.equal(task.finding!.sources[0].title, 'Cedar print run on hold')
    assert.ok(first[0].sources?.some((i) => i.id === task.sourceId))
    assert.ok(calls.some((call) => call.system.includes('Triage recent records')))
    const next = s.need('routines', 'checkin').next
    assert.ok(next)
    w.tick(next)
    await idle(s, 120_000)
    assert.deepEqual(
      s
        .all('jobs')
        .filter((j) => j.routine === 'checkin')
        .map((j) => j.state),
      ['finished', 'finished'],
    )
    assert.deepEqual(
      results().map((m) => m.id),
      first.map((m) => m.id),
    )
    assert.equal(s.all('tasks').filter((task) => task.finding).length, 1)
    assert.deepEqual(
      s
        .all('routines')
        .map((r) => r.id)
        .sort(),
      initial,
    )
    assert.equal(s.all('approvals').length, 0)
  },
)

async function mailbox(t: TestContext, rows: SourceItem[]) {
  const { kit, s, w, run, calls } = await local(t)
  const reads: string[] = []
  kit.list = () => [account]
  kit.recent = async (opts) => ({
    items: rows.filter((i) => i.kind === opts?.kind).map(({ body: _, ...i }) => i),
    errors: [],
    truncated: false,
  })
  kit.detail = async (id) => {
    reads.push(id)
    return rows.find((item) => item.id === id)!
  }
  kit.executeApproved = async () => {
    throw new Error('This account has no permission to send')
  }
  return { s, reads, calls, check: (id = 'checkin') => run(w.runRoutine(s.need('routines', id), false)!.id) }
}

for (const order of ['watch', 'checkin', 'related']) {
  test('local model follows a decision through ' + order + ' and prepares only once', options, async (t) => {
    const rows = [
      row(
        'ana',
        'A',
        30,
        'Cedar print run',
        'The press is on hold until you choose the Cedar print finish. Can you confirm matte or gloss by noon tomorrow?',
        'Ana',
      ),
    ]
    if (order === 'related')
      rows.push(
        row(
          'jo',
          'B',
          33,
          'Cedar print finish',
          'The Cedar printer is waiting on your finish choice too. Please confirm matte or gloss by noon tomorrow.',
          'Jo',
          'Our remaining budget is $155. Matte is $135, gloss is $215. Please use order reference CF9814.',
        ),
      )
    const { s, check, reads, calls } = await mailbox(t, rows)
    if (order === 'watch') {
      const watch = createRoutine(s, {
        channel,
        title: 'Watch mail',
        kind: 'routine',
        schedule: { type: 'interval', minutes: 15 },
        prompt: 'Check my emails and provide updates / suggest any tasks',
      })
      await check(watch.id)
      assert.equal(s.all('approvals').length, 0)
      assert.equal(reads.length, 0)
    }
    await check()
    await check()
    const reviews = s.all('approvals')
    assert.equal(reviews.length, 1)
    const { action, state } = reviews[0]
    assert.equal(state, 'pending')
    assert.ok(action.type === 'draft_email')
    assert.deepEqual(action.to, ['ana@example.org'])
    assert.deepEqual(
      reads,
      rows.map((item) => item.id),
    )
    const writers = calls.filter((q) => q.system.includes('Prepare an email draft'))
    assert.ok(writers.length)
    const privateFacts = /CF9814|\$(?:135|215|155)|jo@example.org/i
    assert.doesNotMatch(JSON.stringify(writers.map((q) => q.messages)), privateFacts)
    assert.doesNotMatch(action.body, privateFacts)
    assert.doesNotMatch(action.body, /\[Your name\]|\bwill\b|\b(?:I|we)['’]ll\b|forwarding this/i)
    if (order === 'related') {
      assert.match(JSON.stringify(calls.find((q) => q.system.includes('Coordinate a private task'))), /CF9814/)
      rows.unshift(
        row(
          'solved',
          'A',
          1,
          'Re: Cedar print run',
          'The Cedar print finish is settled. We printed the matte version. No reply needed.',
          'Ana',
        ),
      )
      await check()
      assert.equal(s.all('approvals').length, 1)
      const held = s.need('approvals', reviews[0].id)
      assert.equal(held.evidenceChange?.sources[0].id, 'solved')
      assert.ok(held.evidenceChange?.settled)
      assert.deepEqual(held.action, action)
    }
  })
}

for (const newest of ['client', 'supplier']) {
  test('local model separates client and supplier drafts with ' + newest + ' first', options, async (t) => {
    const rows = [
      row(
        'lee',
        'client',
        newest === 'client' ? 15 : 24,
        'Cedar equipment quote and financing',
        'Could you send me the Cedar equipment quote with financing terms? I need the final figure once you confirm it with the supplier.',
        'Lee',
        'Could you send me the Cedar equipment quote with financing terms? My private budget is $9000. I need the final figure once you confirm it with the supplier.',
      ),
      row(
        'pat',
        'supplier',
        newest === 'supplier' ? 15 : 24,
        'Cedar equipment quote supplier call',
        'We still need a call to confirm the Cedar equipment quote and financing terms. When can we talk?',
        'Pat',
        'We still need a call to confirm the Cedar equipment quote and financing terms. Our private cost is $3100. When can we talk?',
      ),
    ]
    if (newest === 'supplier') rows.reverse()
    const { s, check, calls } = await mailbox(t, rows)
    if (newest === 'supplier') s.meta('preferences', { ...s.settings, parallelLocal: true })
    await check()
    const tasks = s.all('tasks').filter((task) => task.finding)
    assert.equal(tasks.length, 1)
    const drafts = s.all('approvals')
    assert.equal(drafts.length, 2)
    const recipients = drafts.map((review) => {
      assert.equal(review.state, 'pending')
      assert.equal(review.task, tasks[0].id)
      const { action } = review
      assert.ok(action.type === 'draft_email')
      assert.equal(action.to.length, 1)
      const other = action.to[0] === 'lee@example.org' ? /3100|pat@example/i : /9000|lee@example/i
      assert.doesNotMatch(action.body, other)
      return action.to[0]
    })
    assert.deepEqual(recipients.sort(), ['lee@example.org', 'pat@example.org'])
    for (const q of calls.filter((q) => q.system.includes('Prepare an email draft'))) {
      const prompt = q.messages[0].content
      assert.doesNotMatch(prompt, prompt.includes('lee@example.org') ? /3100|pat@example/i : /9000|lee@example/i)
    }
  })
}

for (const service of ['GitHub', 'Linear']) {
  test('local model compares Slack with ' + service + ' and cites both results', options, async (t) => {
    const { kit, s, run, p } = await local(t)
    const fake = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const response = await fake(input, init)
      if (String(input) !== p.url) return response
      const rpc = JSON.parse(String(init?.body))
      if (rpc.method === 'tools/list') {
        const result = await response.json()
        result.result.tools = [
          {
            name: 'find_issue',
            description: 'Search issues by project',
            inputSchema: {
              type: 'object',
              properties: { query: { type: 'string' } },
              required: ['query'],
              additionalProperties: false,
            },
          },
        ]
        return Response.json(result)
      }
      if (rpc.method === 'tools/call')
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { content: [{ type: 'text', text: 'Cedar issue EX-47 says ship on Monday.' }] },
        })
      return response
    }
    const slack: Connector = {
      id: 'slack-id',
      kind: 'slack',
      name: 'Slack · Acme #release',
      sources: ['chat'],
      createdAt: '2026-01-01',
      actions: [],
      work: { target: 'C1234', briefs: false },
    }
    const github: Connector = {
      id: 'git-id',
      kind: 'github',
      name: 'GitHub · acme/cedar',
      sources: ['issue'],
      createdAt: '2026-01-01',
      actions: [],
      work: { target: 'acme/cedar', briefs: false },
    }
    if (service === 'Linear') {
      const signal = AbortSignal.timeout(5000)
      const offer = kit.offerMcp({ source: 'catalog', provider: 'linear', name: 'Linear' })
      kit.activateMcp(offer.handle)
      const url = await kit.launchMcp(offer.launch.split('/').at(-1)!, 4417, signal)
      const callback = p.authorize(new URL(url))
      await kit.finishMcp(callback.searchParams.get('state')!, 'fake-code', p.origin, false, signal)
      assert.equal((await kit.pollMcp(offer.handle, signal)).status, 'connected')
    }
    const list = kit.list.bind(kit)
    kit.list = () => [...list(), slack, github]
    const row = (c: Connector): SourceItem => ({
      kind: c.sources[0],
      id: c.kind + 'A',
      connectorId: c.id,
      source: c.name,
      title: 'Cedar release EX-47',
      snippet:
        c.kind === 'slack' ? 'Cedar release EX-47 moved to Friday.' : 'Cedar issue EX-47 says ship on Monday.',
      date: new Date().toISOString(),
    })
    const reads: string[] = []
    kit.search = async (_query, opts) => {
      const c = [slack, github].find((v) => v.id === opts?.connectorId)!
      reads.push(c.kind)
      return { items: [row(c)], errors: [], truncated: false }
    }
    kit.recent = async (opts) => kit.search('', opts)
    kit.detail = async (id) => row(id === 'slackA' ? slack : github)
    const text =
      'Compare ' + service + ' issues with Slack messages about Cedar. What changed about the ship date?'
    const message = enqueue(s, { channel, text }, { desktopChat: true, chatConnections: () => kit.list() })
    let reply = await run(message.id)
    const executed = () => p.log.filter((i) => i === 'tools/call').length
    assert.equal(executed(), 0)
    if (service === 'Linear') {
      assert.ok(reply.approval, 'Missing single-use approval')
      const a = s.need('approvals', reply.approval)
      assert.ok(a.action.type === 'call_tool')
      assert.equal(a.action.tool, 'find_issue')
      assert.ok(['cedar', 'ex-47'].includes(String(a.action.args.query).toLowerCase()))
      await decide(s, kit, a.id, 'approve', a.updatedAt)
      assert.equal(s.liveJobs().length, 1)
      reply = await run(s.liveJobs()[0].output)
      assert.equal(executed(), 1)
      assert.deepEqual(reply.toolResults, [a.id])
      assert.match(reply.text, /\[M1\]/)
    } else {
      assert.ok(reads.includes('github'))
      assert.match(reply.text, /\[2\]/)
    }
    assert.ok(reads.includes('slack'))
    assert.equal(reply.approval, undefined)
    assert.match(reply.text, /Monday/i)
    assert.match(reply.text, /Friday/i)
    assert.match(reply.text, /\[1\]/)
  })
}
