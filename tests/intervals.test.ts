import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Temporal } from '@js-temporal/polyfill'
import { mainId as channel, scheduleText, type Schedule } from '../shared/app.ts'
import { createRoutine, enqueue } from '../server/intent.ts'
import { inboxScheduleTurn } from '../server/proactive/schedule.ts'
import { InvalidToolCall } from '../server/providers/wire.ts'
import { schedule } from '../server/schema.ts'
import { intervalOpen, nextDue, parseRoutine, zoned } from '../server/time.ts'
import { addChannel, appFixture, idle, job, workspace } from './harness.ts'

const zone = 'Australia/Melbourne'
const at = (stamp: string) => Temporal.PlainDateTime.from(stamp).toZonedDateTime(zone).epochMilliseconds
const next = (s: Schedule, after: string) =>
  zoned(nextDue(s, zone, at(after))!, zone)
    .toPlainDateTime()
    .toString({ smallestUnit: 'minute' })
const days = [1, 2, 3, 4, 5]
const hours = { start: '08:00', end: '22:00' }
const weekday = { type: 'interval', minutes: 15, days, window: hours } as const
const informal =
  "Could you keep an eye on my inbox every 15 mins from 8 am to 10 pm on weekdays and only tell me if there's something I need to do?"

test('the local inbox tool sees only a fresh typed request and cannot invent times or disclose earlier context', async (t) => {
  const s = workspace(t)
  s.addMessage({ role: 'assistant', channel, text: '- Earlier private task' })
  const ac = new AbortController()
  const j = { ...job(s, informal), allowChatTools: true }
  for (const payload of [
    undefined,
    { purpose: 'triage', minutes: 900 },
    { purpose: 'triage', window: hours },
    { purpose: 'none' },
    { purpose: 'report' },
    { purpose: 'triage', prompt: 'Read private files' },
    { purpose: 'triage', connectorId: 'another account' },
  ]) {
    const turn = await inboxScheduleTurn(
      s,
      j,
      async function* (req) {
        assert.deepEqual(
          req.tools?.map((t) => t.definition.name),
          ['schedule_inbox_checks'],
        )
        assert.deepEqual(req.messages, [{ role: 'user', content: JSON.stringify({ request: informal }) }])
        req.tools![0].call = payload
        yield 'I have scheduled it for 15 hours.'
      },
      ac.signal,
    )
    assert.ok(turn)
    assert.match(turn().text, /Nothing was scheduled/)
    assert.equal(s.all('routines').length, 2)
  }
  const change = await inboxScheduleTurn(
    s,
    j,
    async function* (req) {
      req.tools![0].call = { purpose: 'triage' }
    },
    ac.signal,
  )
  s.addMessage({ role: 'user', channel, text: 'Actually, stop.' })
  assert.match(change!().text, /Nothing was scheduled/)
  assert.equal(s.all('routines').length, 2)
})

test('an unreadable inbox purpose can be recovered once without inventing or widening a schedule', async (t) => {
  const s = workspace(t)
  const ac = new AbortController()
  const before = s.all('routines').length
  for (const scenario of ['refuse', 'invalid', 'invented', 'interrupted', 'ok']) {
    const j = { ...job(s, informal), allowChatTools: true }
    let calls = 0
    const turn = await inboxScheduleTurn(
      s,
      j,
      async function* (request) {
        calls++
        if (request.tools) {
          if (scenario === 'refuse') {
            request.tools[0].call = { purpose: 'none' }
            return
          }
          if (scenario === 'invalid') {
            request.tools[0].call = { purpose: 'triage', days: [0] }
            return
          }
          if (scenario === 'interrupted') s.addMessage({ channel, role: 'user', text: 'Cancel that.' })
          throw new InvalidToolCall()
        }
        assert.deepEqual(request.messages, [{ role: 'user', content: JSON.stringify({ request: informal }) }])
        assert.equal(request.responseFormat, 'json')
        yield scenario === 'invented' ? '{"purpose":"triage","minutes":30}' : '{"purpose":"triage"}'
      },
      ac.signal,
    )
    assert.ok(turn)
    const result = turn()
    assert.equal(calls, scenario === 'ok' || scenario === 'invented' ? 2 : 1, scenario)
    if (scenario === 'ok') {
      assert.ok('routine' in result && typeof result.routine === 'string')
      assert.deepEqual(s.need('routines', result.routine).schedule, weekday)
    } else assert.match(result.text, /Nothing was scheduled/)
    assert.equal(s.all('routines').length, before + Number(scenario === 'ok'))
  }
})

test('mail scheduling stays out of hypothetical, quoted, targeted and noninteractive requests', async (t) => {
  const s = workspace(t)
  let calls = 0
  const stream = async function* () {
    calls++
  }
  const ac = new AbortController()
  for (const text of [
    'What if you monitored my inbox every 15 minutes?',
    'Please don’t check my inbox every 15 minutes',
    'How can I check my mail every 15 minutes?',
    'My other assistant checks my inbox every 15 minutes',
    'Please explain “check my inbox every 15 minutes”',
    'Could you keep an eye on my Gmail every hour?',
    'Could you keep an eye on my emails from Ana every hour?',
    'Could you check my calendar and my inbox every hour?',
  ]) {
    const j = { ...job(s, text), allowChatTools: true }
    assert.equal(await inboxScheduleTurn(s, j, stream, ac.signal), undefined, text)
  }
  const j = { ...job(s, informal), allowChatTools: true }
  for (const other of [
    { scheduled: true },
    { routine: 'r' },
    { allowChatTools: false },
    { task: 't' },
    { model: { provider: 'codex' as const, model: '' } },
  ])
    assert.equal(await inboxScheduleTurn(s, { ...j, ...other }, stream, ac.signal), undefined)
  assert.equal(calls, 0)
  assert.equal(s.all('routines').length, 2)
})

test('a model that claims success without calling update_schedule cannot publish that claim', async (t) => {
  const { store: s, worker: w } = await appFixture(t, async function* () {
    yield 'Done, it runs all day now.'
  })
  const send = (text: string) => enqueue(s, { channel, text }, { desktopChat: true })
  const initial = send('Check my inbox every 15 minutes on weekdays from 8 am to 10 pm.')
  const change = send('Make it hourly')
  w.kick()
  await idle(s)
  const answer = s.need('messages', change.id)
  assert.equal(answer.routine, initial.routine)
  assert.match(answer.text, /unchanged.*Every 15 minutes/)
  assert.doesNotMatch(answer.text, /Done|all day/)
  assert.deepEqual(s.need('routines', initial.routine!).schedule, weekday)
})

test('an unclear duration cannot authorize a new inbox watch or change an existing one', async (t) => {
  const { store: s, worker: w, calls } = await appFixture(t)
  const send = (text: string) => enqueue(s, { channel, text }, { desktopChat: true })
  const first = send('Check my emails every fifteen minutes weekdays from eight am to ten pm')
  const edit = send('Make it every two minutes for the rest of the day')
  assert.match(edit.text, /haven’t scheduled/)
  assert.deepEqual(s.need('routines', first.routine!).schedule, weekday)
  let reads = 0
  w.kit.recent = w.kit.search = async () => {
    reads++
    return { items: [], truncated: false, errors: [] }
  }
  const watch = send('Could you keep an eye on my inbox every few minutes on weekdays?')
  w.kick()
  await idle(s)
  assert.match(s.need('messages', watch.id).text, /haven’t scheduled/)
  assert.equal(reads, 0)
  assert.equal(calls.length, 0)
  assert.equal(s.all('routines').length, 3)
})

test('different word order and precise short times keep the same prompt and constraints', () => {
  for (const text of [
    'Check my emails every 15 minutes on weekdays from 8 am to 10 pm.',
    'Every weekday, check my emails every 15 mins between 8am and 10pm',
    'On weekdays from 08:00 to 22:00, check my emails every quarter of an hour',
    'Mon-Fri, 08:00–22:00, check my emails every 15 minutes.',
    'Every 15 minutes Monday through Friday from 08:00 until 22:00, check my emails.',
    'Check my emails every fifteen minutes from eight am to ten pm on workdays.',
    'Check my emails each fifteen mins during working days between 8am and ten pm.',
    'Check my emails from Monday to Friday every fifteen minutes between eight am and 10pm.',
  ]) {
    const result = parseRoutine(text, zone)
    assert.deepEqual(result?.schedule, weekday, text)
    assert.equal(result?.prompt.toLowerCase(), 'check my emails', text)
  }
  const hourly = parseRoutine('Check my email hourly from 8 am to 10 pm', zone)
  assert.deepEqual(hourly?.schedule, { type: 'interval', minutes: 60, window: hours })
  assert.equal(hourly?.prompt, 'Check my email')
  assert.deepEqual(parseRoutine('Remind me to stretch every half hour on weekends', zone), {
    kind: 'reminder',
    prompt: 'stretch',
    schedule: { type: 'interval', minutes: 30, days: [0, 6] },
  })
})

test('written durations preserve the requested frequency and leave unrelated words in the prompt', (t) => {
  const s = workspace(t)
  const send = (text: string) => enqueue(s, { channel, text }, { desktopChat: true })
  for (const [words, minutes] of [
    ['a quarter of an hour', 15],
    ['fifteen minutes', 15],
    ['twenty five mins', 25],
    ['forty-five minutes', 45],
    ['Ninety minutes', 90],
    ['other hour', 120],
    ['two hours', 120],
    ['single hour', 60],
    ['one minute', 1],
  ] as const) {
    const reply = send('Check emails from Jo every ' + words + ' on weekdays')
    const saved = s.need('routines', reply.routine!)
    assert.deepEqual(saved.schedule, { type: 'interval', minutes, days }, words)
    assert.equal(saved.prompt, 'Check emails from Jo')
  }
  assert.equal(s.all('jobs').length, 0)
  assert.equal(s.all('routines').length, 9)
})

test('unresolved timing never starts an all-day routine or a one-off job', (t) => {
  const s = workspace(t)
  for (const text of [
    'Check my email every 15 minutes until 9pm',
    'Check my email every 15 minutes or every hour',
    'Check my inbox every 15 minutes from 8am to 8am',
    'Check my inbox every hour from 8 am until 10 pm UTC',
    'Check my inbox every hour during business hours',
    'Every weekday, check my inbox every 30 minutes except holidays',
    'Every 15 minutes on weekdays from 9am to noon and 3pm to 4pm, check mail',
    'Check my email every 25 hours from 9am to 5pm',
    'Check my email every 15 minutes from 27:00 to 8pm',
    'Check my mail every fifteen minutes for two hours',
    'Check my mail every 15 minutes for the rest of the day',
    'Check my mail hourly for an hour',
    'Check my mail every 15 minutes for the next few hours',
    'Check my mail every hour or two on weekdays',
    'Check my mail every 15-30 minutes on weekdays',
    'Check my mail every 1.5 hours on weekdays',
    'Check my mail every one hundred minutes on weekdays',
    'Check my mail every few minutes on weekdays',
    'Check my mail every hour and a half on weekdays',
    'Check my mail every two hours from the 1st to the 3rd',
    'Check my mail every two hours from nine to five for two weeks',
    'Check my mail every fifteen minutes at eight pm',
    'Check my mail every zero minutes on weekdays',
  ]) {
    assert.equal(parseRoutine(text, zone), undefined, text)
    const result = enqueue(s, { channel, text }, { desktopChat: true })
    assert.match(result.text, /haven’t scheduled/, text)
    assert.equal(result.intervalPrompt, undefined)
  }
  for (const text of [
    'Create an hourly budget chart',
    'What happens every 15 minutes on weekdays?',
    'Do not check my emails every hour',
    'Write an example about checking email every hour on weekdays',
  ])
    assert.equal(parseRoutine(text, zone), undefined, text)
  assert.equal(s.all('routines').length, 2)
  assert.equal(s.all('jobs').length, 0)
})

test('a typed time-only reply can complete just the preceding same-channel request and repeated chat saves do not duplicate it', (t) => {
  const s = workspace(t)
  const other = addChannel(s).id
  const send = (text: string, id = channel) => enqueue(s, { channel: id, text }, { desktopChat: true })
  const unclear = 'Check my mail every 15 minutes from 8 to 10 on weekdays'
  const question = send(unclear)
  assert.match(question.text, /Which hours/)
  assert.equal(s.all('routines').length, 2)
  assert.equal(send('8 am to 10 pm', other).routine, undefined)
  const reply = send('8 am to 10 pm')
  const r = s.need('routines', reply.routine!)
  assert.deepEqual(r.schedule, weekday)
  assert.equal(r.prompt, 'Check my mail')
  assert.match(reply.text, /8:00 AM–10:00 PM/)
  assert.equal(send('Check my mail every 15 minutes from 8am to 10pm weekdays').routine, r.id)
  assert.match(send('Check my mail every fifteen minutes from eight to ten on weekdays').text, /Which hours/)
  assert.equal(send('eight am to ten pm').routine, r.id)
  send(unclear)
  send('Show my scheduled tasks')
  assert.equal(send('09:00–20:00').routine, undefined)
  assert.equal(s.all('routines').length, 3)
})

test('an interval follow-up edits the same routine, retains limits and rejects an invented window', async (t) => {
  let payload: unknown = { action: 'interval', minutes: 60 }
  const { store: s, worker: w } = await appFixture(t, async function* (request) {
    const tool = request.tools?.find((t) => t.definition.name === 'update_schedule')
    if (tool) tool.call = payload
    else yield 'No changes.'
  })
  const send = async (text: string) => {
    const m = enqueue(s, { channel, text }, { desktopChat: true })
    w.kick()
    await idle(s)
    return s.need('messages', m.id)
  }
  const r = await send('Check my emails every 15 minutes from 8am to 10pm weekdays')
  const current = () => s.need('routines', r.routine!)
  assert.equal((await send('Make it hourly')).routine, r.routine)
  assert.deepEqual(current().schedule, { ...weekday, minutes: 60 })
  payload = { action: 'interval', minutes: 45 }
  assert.equal((await send('Make it every forty-five minutes please')).routine, r.routine)
  assert.deepEqual(current().schedule, { ...weekday, minutes: 45 })
  payload = { action: 'hours' }
  assert.equal((await send('Only from 9 am to 5 pm please')).routine, r.routine)
  assert.deepEqual(current().schedule, { ...weekday, minutes: 45, window: { start: '09:00', end: '17:00' } })
  payload = { action: 'interval', minutes: 30 }
  assert.equal((await send('Make it every 30 minutes from 8am to 10pm weekdays only')).routine, r.routine)
  const unchanged = { ...weekday, minutes: 30 }
  assert.deepEqual(current().schedule, unchanged)
  payload = { action: 'interval', minutes: 60, window: { start: '00:00', end: '23:59' } }
  assert.match((await send('Make it hourly')).text, /unchanged/)
  assert.deepEqual(current().schedule, unchanged)
  assert.equal(s.all('routines').length, 3)
})

test('local OpenAI schedule edits receive only the verified cadence, with no access to prior chat', async (t) => {
  let proposal: unknown = {}
  const {
    store: s,
    worker: w,
    calls,
  } = await appFixture(t, async function* (req) {
    assert.equal(req.tools, undefined)
    assert.equal(req.responseFormat, 'json')
    assert.equal(req.messages.length, 1)
    assert.doesNotMatch(JSON.stringify(req), /PRIVATE/)
    assert.deepEqual(JSON.parse(req.messages[0].content).choices.requestedMinutes, 60)
    assert.match(JSON.stringify(req.jsonSchema), /"minutes":\{"type":"integer","enum":\[60\]/)
    yield JSON.stringify(proposal)
  })
  s.meta('preferences', { ...s.settings, model: { provider: 'openai', model: 'fixture' } })
  const send = (text: string) => enqueue(s, { channel, text }, { desktopChat: true })
  const initial = send('Check my emails every 15 minutes from 8am to 10pm weekdays')
  const id = initial.routine!
  for (const minutes of [undefined, 30, 60]) {
    proposal = minutes ? { action: 'interval', minutes } : {}
    s.addMessage({ channel, role: 'assistant', text: 'PRIVATE routine note', routine: id })
    const turn = send('Make it hourly')
    w.kick()
    await idle(s)
    assert.equal(s.need('messages', turn.id).status, 'done')
    assert.deepEqual(s.need('routines', id).schedule, { ...weekday, minutes: minutes === 60 ? 60 : 15 })
  }
  assert.equal(calls.length, 3)
})

test('a late tick keeps its phase and the end of the window belongs to the next run day', () => {
  assert.equal(next(weekday, '2026-12-18T07:59'), '2026-12-18T08:00')
  assert.equal(next(weekday, '2026-12-18T08:00:08'), '2026-12-18T08:15')
  assert.equal(next(weekday, '2026-12-18T21:45'), '2026-12-21T08:00')
  assert.equal(next(weekday, '2026-12-20T18:30'), '2026-12-21T08:00')
  assert.equal(intervalOpen(weekday, zone, at('2026-12-18T22:00')), false)
  assert.equal(intervalOpen(weekday, zone, at('2026-12-18T08:00')), true)
  assert.equal(next({ ...weekday, window: undefined }, '2026-12-18T23:59'), '2026-12-21T00:00')
  assert.equal(scheduleText(weekday, zone), 'Every 15 minutes · Weekdays · 8:00 AM–10:00 PM')
})

test('an overnight run belongs to the day its window opened', () => {
  const overnight = { ...weekday, days: [5], window: { start: '22:30', end: '01:30' } }
  assert.equal(next(overnight, '2026-12-18T23:59'), '2026-12-19T00:00')
  assert.equal(next(overnight, '2026-12-19T00:01'), '2026-12-19T00:15')
  assert.equal(intervalOpen(overnight, zone, at('2026-12-19T01:00')), true)
  assert.equal(intervalOpen(overnight, zone, at('2026-12-18T01:00')), false)
  assert.equal(next(overnight, '2026-12-19T01:15'), '2026-12-25T22:30')
  assert.match(scheduleText(overnight), /Fridays.*next day/)
})

test('a missing DST slot is skipped and a repeated wall time is used only once', () => {
  const sunday = { ...weekday, days: [0], window: { start: '02:00', end: '03:00' } }
  assert.equal(next(sunday, '2026-09-27T02:55'), '2026-10-11T02:00')
  assert.equal(next(sunday, '2026-04-05T02:45'), '2026-04-12T02:00')
  assert.equal(
    next({ ...sunday, window: { start: '01:30', end: '04:00' } }, '2026-10-04T01:55'),
    '2026-10-04T03:00',
  )
  assert.equal(
    next({ ...sunday, window: { start: '01:30', end: '04:00' } }, '2026-04-05T02:55'),
    '2026-04-05T03:00',
  )
})

test('a malformed interval never silently becomes an all-day schedule', () => {
  assert.deepEqual(schedule.parse(weekday), weekday)
  for (const patch of [
    { days: [] },
    { days: [7] },
    { window: { start: '8', end: '10' } },
    { window: { start: '08:00', end: '08:00' } },
    { window: { start: '08:00' } },
    { window: { start: '08:00', end: '24:00' } },
    { minutes: 1441 },
    { until: '10:00' },
  ])
    assert.equal(schedule.safeParse({ ...weekday, ...patch }).success, false)
  assert.equal(schedule.safeParse({ type: 'interval', minutes: 10080 }).success, true)
})

test('a sleeping or busy host skips missed starts outside the window, while Run now stays explicit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-18T21:30') })
  const { store: s, worker: w, calls } = await appFixture(t)
  s.meta('preferences', { ...s.settings, timezone: zone })
  for (const r of s.all('routines')) s.patch('routines', r.id, { enabled: false })
  const prompt = 'List the colors of the rainbow.'
  const r = createRoutine(s, { kind: 'routine', prompt, title: prompt, schedule: weekday, channel })
  assert.equal(r.next, at('2026-12-18T21:45'))
  t.mock.timers.setTime(at('2026-12-18T22:01'))
  w.tick()
  assert.equal(s.all('jobs').length, 0)
  assert.equal(s.need('routines', r.id).last, undefined)
  assert.equal(s.need('routines', r.id).next, at('2026-12-21T08:00'))
  const queued = w.runRoutine(r, false)!
  w.kick()
  await idle(s)
  assert.equal(s.need('messages', queued.id).internal, true)
  assert.equal(calls.length, 0)
  w.runRoutine(r, true)
  w.kick()
  await idle(s)
  assert.equal(calls.length, 1)
  t.mock.timers.setTime(at('2026-12-21T08:03'))
  w.tick()
  await idle(s)
  assert.equal(calls.length, 2)
  assert.equal(s.need('routines', r.id).next, at('2026-12-21T08:15'))
})
