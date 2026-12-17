import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { Connector, SourceItem } from '../shared/connectors.ts'
import { mainId as channel } from '../shared/app.ts'
import { enqueue } from '../server/intent.ts'
import { appFixture, idle } from './harness.ts'

const apple: Connector = {
  kind: 'apple',
  apple: 'reminders',
  appleStatus: 'connected',
  id: 'reminders-fixture',
  name: 'Apple Reminders',
  sources: ['reminder'],
  actions: [],
  createdAt: '2026-01-01',
}
const synthetic: SourceItem = {
  id: 'item',
  kind: 'reminder',
  title: 'Private reminder',
  date: '2026-01-01',
  connectorId: apple.id,
  source: apple.name,
  snippet: 'Private body',
}

async function fixture(t: TestContext) {
  const {
    store: s,
    worker: w,
    calls,
  } = await appFixture(t, async function* (request) {
    const tool = request.tools?.find((t) => t.definition.name === 'inspect_connection')
    if (tool) tool.call = { action: 'test' }
    else yield 'I have no access to external tools.'
  })
  let readings = 0
  let items = [synthetic]
  let available: Connector[] = []
  w.kit.list = () => available
  w.kit.recent = async (options) => {
    readings++
    assert.equal(options?.connectorId, apple.id)
    assert.equal(options?.kind, 'reminder')
    return { items, errors: [], truncated: false }
  }
  const send = async (text: string) => {
    const output = enqueue(s, { channel, text }, { desktopChat: true })
    w.kick()
    await idle(s)
    const m = s.need('messages', output.id)
    assert.equal(m.status, 'done', m.error)
    return m
  }
  return {
    s,
    w,
    calls,
    send,
    readings: () => readings,
    empty: () => {
      items = []
    },
    set: (...connectors: Connector[]) => (available = connectors),
  }
}

test('connection setup and a real read cannot edit the previous interval or turn a prior inbox list into tasks', async (t) => {
  const { s, calls, send, set, readings } = await fixture(t)
  const active = await send('Please check my emails every 15 minutes and provide updates')
  const routine = s.need('routines', active.routine!)
  const count = s.all('tasks').length
  s.addMessage({ channel, role: 'assistant', text: '- Review invitations\n- Complete intake form' })
  for (const text of ['setup apple reminders for me', 'Set up Apple Reminders for me']) {
    const setup = await send(text)
    assert.deepEqual(setup.link, { type: 'plugins', id: 'apple-reminders', title: 'Apple Reminders' })
    assert.match(setup.text, /isn’t connected/)
  }
  assert.equal(readings(), 0)
  set(apple)
  const result = await send('i have apple reminders plugin connected test it pls')
  assert.match(result.text, /passed the read check.*1 incomplete reminder.*read-only/)
  assert.doesNotMatch(result.text, /Private/)
  assert.equal(readings(), 1)
  await send('Could you sanity check that connection for me?')
  assert.equal(readings(), 2)
  assert.ok(calls.length >= 2)
  for (const call of calls) {
    assert.deepEqual(
      call.tools?.map((t) => t.definition.name),
      ['inspect_connection'],
    )
    assert.doesNotMatch(JSON.stringify(call), /Private|invitations|intake form|15 minutes|reminders-fixture/)
  }
  assert.deepEqual(s.need('routines', routine.id), routine)
  assert.equal(s.all('approvals').length, 0)
  assert.equal(s.all('tasks').length, count)
})

test('Apple access is verified without a model response and no write access is inferred', async (t) => {
  const { send, w, s, set, readings, empty: clearItems } = await fixture(t)
  w.stream = async function* () {
    yield 'I cannot use this plugin.'
  }
  set(apple)
  clearItems()
  const empty = await send('Please test my Apple Reminders connection')
  assert.match(empty.text, /no incomplete reminders.*read-only/)
  set({ ...apple, appleDestination: 'Private list', actions: ['create_reminder'] })
  const enabled = await send('Is my Apple Reminders plugin working?')
  assert.match(enabled.text, /for your approval/)
  assert.doesNotMatch(enabled.text, /Private list|read-only/)
  set({ ...apple, appleStatus: 'denied' })
  assert.match(
    (await send('Test Apple Reminders')).text,
    /Full Access.*Reconnect.*denied.*Privacy & Security → Reminders/,
  )
  set({ ...apple, apple: 'calendar', appleStatus: 'denied', sources: ['event'] })
  assert.match((await send('Test Apple Calendar')).text, /Full Access.*Reconnect.*Privacy & Security → Calendars/)
  set({ ...apple, appleStatus: 'offline' })
  assert.match((await send('Test Apple Reminders')).text, /offline/)
  set(apple)
  assert.equal(readings(), 2)
  await send('Do not test my Apple Reminders plugin. Is it connected?')
  assert.equal(readings(), 2)
  assert.equal(s.all('approvals').length, 0)
})

test('read requests, examples and setup stay distinct even when a model returns a malformed call', async (t) => {
  const { send, w, s, set } = await fixture(t)
  set(apple)
  let attempts = 0
  let reads = 0
  w.kit.recent = async (opts) => {
    assert.equal(opts?.kind, 'reminder')
    reads++
    return { items: [], errors: [], truncated: false }
  }
  w.stream = async function* (request) {
    attempts++
    const tool = request.tools?.find((t) => t.definition.name === 'inspect_connection')
    if (tool) tool.call = { action: 'test', account: 'other' }
    else yield 'I cannot see your reminders.'
  }
  assert.match((await send('Can you see my Apple Reminders?')).text, /connected.*read-only/)
  assert.equal(reads, 0)
  assert.match((await send('Explain how I can test my Apple Reminders plugin')).text, /connected.*read-only/)
  assert.equal(reads, 0)
  assert.match((await send('Show my Apple Reminders')).text, /no incomplete Apple Reminders/)
  assert.equal(reads, 1)
  assert.equal(attempts, 1)
  assert.match((await send('Set up my Apple Calendar')).text, /isn’t connected/)
  assert.equal(s.all('approvals').length, 0)
})

test('a displayed list or an old schedule cannot authorize unrelated chat actions', async (t) => {
  const { send, s, calls } = await fixture(t)
  const active = await send('Check my emails every 15 minutes')
  const original = s.need('routines', active.routine!)
  const count = s.all('tasks').length
  for (const text of [
    'What should I do first?',
    'Check the printer',
    'Why did you save those tasks?',
    'I am working on Slack',
    'How do I test GitHub releases?',
    'Set up the test suite for this project',
    'Why did that take 15 hours?',
  ]) {
    s.addMessage({ channel, role: 'assistant', text: '- Old item one\n- Old item two' })
    const m = await send(text)
    assert.equal(m.link, undefined, text)
    assert.equal(calls.at(-1)?.tools, undefined, text)
  }
  s.addMessage({ channel, role: 'assistant', text: 'Scheduled.', routine: original.id })
  s.addMessage({ channel, role: 'assistant', text: 'A task finished.', task: 'unrelated' })
  await send('pause it')
  assert.deepEqual(s.need('routines', original.id), original)
  assert.equal(s.all('tasks').length, count)
})

test('failed, partial or disconnected checks never claim success or expose provider errors', async (t) => {
  const { send, w, set } = await fixture(t)
  set(apple)
  w.kit.recent = async () => ({
    items: [synthetic],
    errors: [{ connectorId: apple.id, message: 'private error' }],
    truncated: false,
  })
  const result = await send('Test Apple Reminders')
  assert.match(result.text, /couldn’t verify/)
  assert.doesNotMatch(result.text, /private|passed/i)
  w.kit.recent = async () => {
    set()
    return { items: [synthetic], errors: [], truncated: false }
  }
  assert.match((await send('Test Apple Reminders')).text, /couldn’t verify/)
})

test('a connection test is bound to one account and cannot launch an arbitrary MCP', async (t) => {
  const { send, set, readings } = await fixture(t)
  const mail: Connector = {
    kind: 'google',
    id: 'one',
    name: 'Gmail',
    sources: ['mail'],
    actions: [],
    createdAt: '2026-01-01',
  }
  set(mail, { ...mail, id: 'two' })
  assert.match((await send('Test my Gmail plugin')).text, /2 Gmail connections/)
  set({
    kind: 'mcp',
    id: 'books',
    name: 'Library (local)',
    sources: ['tool'],
    actions: ['call_tool'],
    createdAt: '2026-01-01',
  })
  assert.match((await send('Test my Library (local) plugin')).text, /haven’t run a tool/)
  assert.equal(readings(), 0)
})

test('interval tool ignores invented numbers, mismatched units and unrelated topics', async (t) => {
  const { s, w, calls, send } = await fixture(t)
  w.stream = async function* (request) {
    const tool = request.tools?.find((t) => t.definition.name === 'update_schedule')
    if (tool) tool.call = { action: 'interval', minutes: 900 }
    else yield 'No schedule change.'
  }
  const initial = await send('Check my emails every 15 minutes')
  const original = s.need('routines', initial.routine!)
  for (const text of [
    'Make it hourly',
    'Set it to 15 minutes',
    'Change how often it runs',
    'Could you test my access?',
    'How often does it run?',
    'Please review my other plans',
  ]) {
    s.addMessage({ channel, role: 'assistant', text: 'Scheduled.', routine: original.id })
    const result = await send(text)
    if (text.startsWith('Make it')) assert.match(result.text, /unchanged/)
    assert.deepEqual(s.need('routines', original.id), original)
  }
  assert.ok(!calls.at(-1)?.tools?.some((t) => t.definition.name === 'update_schedule'))
  s.addMessage({ channel, role: 'assistant', text: 'An unrelated reply.' })
  await send('Make it every 15 hours')
  assert.ok(!calls.at(-1)?.tools?.some((t) => t.definition.name === 'update_schedule'))
  assert.deepEqual(s.need('routines', original.id), original)
})
