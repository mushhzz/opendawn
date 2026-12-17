import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { mainId as channel } from '../shared/app.ts'
import { enqueue } from '../server/intent.ts'
import { addChannel, appFixture, idle, workspace } from './harness.ts'

const list =
  'Suggestions:\n*   **Review budget**: Check totals.\n*   **Prepare agenda**: Read notes.\n*   Confirm dinner.'

test('a model can select suggestions, save without running, and retry without duplicates', async (t) => {
  const { store: s, worker: w } = await appFixture(t, async function* (request) {
    assert.equal(request.tools?.[0]?.definition.name, 'save_tasks')
    request.tools![0].call = { ids: ['1', '3', '1'] }
  })
  s.addMessage({ channel, role: 'assistant', text: list })
  s.addMessage({ channel: addChannel(s).id, role: 'assistant', text: '- Unrelated' })
  const before = s.all('tasks').length
  const c = { channel, text: 'Put the first and last on my to-do list', idempotencyKey: randomUUID() }
  const m = enqueue(s, c, { desktopChat: true })
  w.kick()
  await idle(s)
  const ids = s.need('messages', m.id).plan!
  assert.deepEqual(
    ids.map((id) => s.need('tasks', id).prompt),
    ['Review budget: Check totals.', 'Confirm dinner.'],
  )
  assert.ok(ids.every((id) => s.need('tasks', id).status === 'later'))
  assert.equal(enqueue(s, c, { desktopChat: true }).id, m.id)
  const retry = enqueue(s, { channel, text: 'Save those again' }, { desktopChat: true })
  w.kick()
  await idle(s)
  assert.deepEqual(s.need('messages', retry.id).plan, ids)
  assert.equal(s.all('tasks').length, before + 2)
  assert.equal(s.all('jobs').length, 2)
})

test('a missed task call retries only its arguments and never streams an unverified success', async (t) => {
  const {
    store: s,
    worker: w,
    calls,
  } = await appFixture(t, async function* (request) {
    assert.doesNotMatch(JSON.stringify(request.messages), /secret earlier topic|Already saved/)
    const selection = JSON.parse(request.messages[0].content)
    assert.equal(request.messages.length, 1)
    if (request.tools) {
      yield 'Already saved.'
      assert.ok(!s.all('messages').some((m) => m.text.includes('Already saved')))
      return
    }
    assert.equal(request.responseFormat, 'json')
    assert.equal(request.jsonSchema?.additionalProperties, false)
    if (selection.request === 'make the tasks') {
      assert.equal(selection.choices[0].length, 3)
      yield '{"ids":["1","2","3"]}'
    } else {
      assert.equal(selection.choices.length, 1)
      assert.match(selection.choices[0].title, /Prepare agenda/)
      yield '{"changes":[{"id":"1","action":"complete"}]}'
    }
  })
  const send = async (text: string) => {
    const m = enqueue(s, { channel, text }, { desktopChat: true })
    w.kick()
    await idle(s)
    return s.need('messages', m.id)
  }
  s.addMessage({ channel, role: 'assistant', text: '- A secret earlier topic.' })
  s.addMessage({ channel, role: 'assistant', text: list })
  const saved = await send('make the tasks')
  assert.equal(saved.plan?.length, 3)
  const updated = await send('I finished the agenda')
  assert.deepEqual(updated.plan, [saved.plan![1]])
  assert.deepEqual(
    saved.plan!.map((id) => s.need('tasks', id).status),
    ['later', 'done', 'later'],
  )
  assert.equal(calls.length, 4)
  assert.equal(s.all('approvals').length, 0)
})

test('recovery leaves the list untouched after a refusal, invalid response or changed request', async (t) => {
  let scenario = ''
  let previous = ''
  const {
    store: s,
    worker: w,
    calls,
  } = await appFixture(t, async function* (request) {
    if (request.tools) {
      yield scenario === 'refusal' ? 'NONE' : 'I saved everything.'
      return
    }
    if (scenario === 'interrupted') s.addMessage({ channel, role: 'user', text: 'Actually stop' })
    if (scenario === 'edited') s.patch('messages', previous, { text: '- Something different', edited: true })
    if (scenario === 'model') s.meta('preferences', { ...s.settings, model: { provider: 'codex', model: '' } })
    if (scenario === 'incomplete') throw new Error('Disconnected during retry')
    yield scenario === 'bad' ? '{"ids":["1"],"action":"start"}' : scenario === 'no choice' ? '{}' : '{"ids":["1"]}'
  })
  const before = s.all('tasks').length
  for (scenario of ['refusal', 'bad', 'no choice', 'incomplete', 'interrupted', 'edited', 'model']) {
    const held = calls.length
    previous = s.addMessage({ channel, role: 'assistant', text: list + '\n' + scenario }).id
    const m = enqueue(s, { channel, text: 'make the tasks' }, { desktopChat: true })
    w.kick()
    await idle(s)
    const answer = s.need('messages', m.id)
    assert.equal(answer.plan, undefined, scenario)
    assert.match(answer.text, /unchanged|No tasks were saved/, scenario)
    assert.equal(calls.length, held + (scenario === 'refusal' ? 1 : 2))
    assert.equal(s.all('tasks').length, before)
  }
})

test('unknown IDs, ordinary answers and noninteractive prompts cannot save tasks', async (t) => {
  const {
    store: s,
    worker: w,
    calls,
  } = await appFixture(t, async function* (request) {
    if (request.tools?.[0] && calls.length === 1) request.tools[0].call = { ids: ['1', '99'] }
    else yield 'Just advice.'
  })
  const before = s.all('tasks').length
  for (const [text, desktopChat] of [
    ['make the tasks', true],
    ['What should I do first?', true],
    ['make the tasks', false],
  ] as const) {
    s.addMessage({ channel, role: 'assistant', text: list })
    const m = enqueue(s, { channel, text }, { desktopChat })
    w.kick()
    await idle(s)
    assert.match(s.need('messages', m.id).text, calls.length === 1 ? /No tasks were saved/ : /Just advice/)
  }
  assert.equal(calls[2].tools, undefined)
  assert.equal(s.all('tasks').length, before)
})

test('a complete interval request immediately creates a live routine without a second save', (t) => {
  const s = workspace(t)
  const m = enqueue(
    s,
    { channel, text: 'please check my emails every 15 minutes and provide updates / suggest any tasks' },
    { desktopChat: true },
  )
  const routine = s.need('routines', m.routine!)
  assert.equal(routine.enabled, true)
  assert.deepEqual(routine.schedule, { type: 'interval', minutes: 15 })
  assert.ok(routine.next && routine.next > Date.now())
  assert.equal(s.all('jobs').length, 0)
})

test('change interval, pause and resume in chat without a duplicate routine', async (t) => {
  const {
    store: s,
    worker: w,
    calls,
  } = await appFixture(t, async function* (request) {
    const tool = request.tools?.find((tool) => tool.definition.name === 'update_schedule')
    if (tool) tool.call = { action: 'interval', minutes: 60 }
    else yield 'No tool'
  })
  const send = (text: string) => enqueue(s, { channel, text }, { desktopChat: true })
  const first = send('check my emails every 15 minutes')
  const count = s.all('routines').length
  const id = first.routine!
  const change = send('make it hourly')
  w.kick()
  await idle(s)
  assert.equal(s.need('messages', change.id).routine, id)
  assert.deepEqual(s.need('routines', id).schedule, { type: 'interval', minutes: 60 })
  assert.equal(send('pause it').routine, id)
  assert.equal(s.need('routines', id).next, null)
  assert.equal(send('resume it').routine, id)
  assert.ok(s.need('routines', id).next)
  assert.equal(s.all('routines').length, count)
  assert.equal(calls.length, 1)
})

test('invalid interval leaves routine unchanged', async (t) => {
  const { store: s, worker: w } = await appFixture(t, async function* (request) {
    const tool = request.tools?.find((tool) => tool.definition.name === 'update_schedule')
    if (tool) tool.call = { action: 'interval', minutes: 0 }
    else yield 'No tool'
  })
  const first = enqueue(s, { channel, text: 'check my emails every 15 minutes' }, { desktopChat: true })
  const before = s.need('routines', first.routine!)
  const change = enqueue(s, { channel, text: 'change how often it runs' }, { desktopChat: true })
  w.kick()
  await idle(s)
  assert.match(s.need('messages', change.id).text, /unchanged/)
  assert.deepEqual(s.need('routines', before.id), before)
})
