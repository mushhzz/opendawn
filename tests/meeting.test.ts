import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mainId } from '../shared/app.ts'
import type { SourceItem, Connector, SearchOptions } from '../shared/connectors.ts'
import { meetingBrief, meetingCandidates, meetingHeading } from '../server/meeting.ts'
import { lookupWindow, sourcesFor } from '../server/lookup.ts'
import { actionType, makeKind, enqueue } from '../server/intent.ts'
import { version } from '../server/files.ts'
import { zoned } from '../server/time.ts'
import { appFixture, idle, workspace, job } from './harness.ts'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

const zone = 'Australia/Melbourne'
const now = Date.parse('2026-12-17T02:00:00Z')
const ask = 'Pull together a brief on this company before my 2 pm meeting.'
const controller = new AbortController()
const event = (id: string, title: string, when: string): SourceItem => ({
  id,
  title,
  date: when,
  start: when,
  kind: 'event',
  connectorId: 'fixture',
  source: 'Calendar',
  location: 'Victoria',
  snippet: 'In person',
})
const early = event('one', 'Birch status', '2026-12-17T00:00:00Z')
const middle = event('two', 'Jacaranda launch review', '2026-12-17T03:00:00Z')
const late = event('three', 'Almond follow-up', '2026-12-17T05:30:00Z')
const meetings = [late, early, middle]

test('meeting requests match local hours, named participants, next and overlapping meetings exactly', () => {
  for (const text of [
    ask,
    'Can you prepare me for my next meeting?',
    'Prepare a brief for my appointment tomorrow.',
    'Create a pre-read for my meeting with Angela.',
    'Prepare me for my Jacaranda meeting with related email and files.',
  ]) {
    assert.ok(meetingBrief(text), text)
    assert.equal(makeKind(text), 'document', text)
    assert.equal(actionType({ text, channel: mainId }), undefined, text)
  }
  for (const text of [
    'Prepare a generic meeting brief template',
    'Create an agenda for an imaginary meeting',
    'Do not use my email. Brief me on my meeting.',
    'How do I prepare for my call?',
    'Prepare me for my interview without using the calendar.',
    'Show my meetings today.',
  ])
    assert.equal(meetingBrief(text), false, text)
  const ids = (text: string, records = meetings) => meetingCandidates(records, text, zone, now).map((x) => x.id)
  assert.deepEqual(ids(ask), ['two'])
  assert.deepEqual(ids('Prepare me for my next meeting.'), ['two'])
  assert.deepEqual(ids('Write a brief for my 16:30 meeting.'), ['three'])
  assert.deepEqual(ids('Brief me on my morning meeting.'), ['one'])
  assert.deepEqual(ids('Prepare me for my Jacaranda meeting with related email and files.'), ['two'])
  assert.deepEqual(ids('Brief me for my 6 pm meeting'), [])
  assert.deepEqual(ids('Give me a brief for my meeting with Chris.'), [])
  assert.deepEqual(
    ids('Give me a brief for my meeting with Chris.', [{ ...middle, attendees: ['Chris Smith'] }]),
    ['two'],
  )
  assert.deepEqual(ids(ask, [middle, { ...middle, id: 'another' }]), ['two', 'another'])
  assert.deepEqual(ids(ask, [{ ...middle, allDay: true }]), [])
  assert.deepEqual(lookupWindow(ask, zone, now), { from: '2026-12-17', until: '2026-12-18', timeZone: zone })
  assert.match(meetingHeading(middle, zone), /2:00\s*pm.*Victoria.*\[1\]/i)
})

test('a tie or absent meeting stops before reading other sources or the full invitation body', async (t) => {
  const s = workspace(t)
  const j = job(s, ask, 'artifact', { kind: 'document' })
  const calls: string[] = []
  let items = [...meetings, { ...middle, id: 'another' }]
  const result = async (options?: SearchOptions) => {
    calls.push(options?.kind || 'all')
    return { items, errors: [], truncated: false }
  }
  const kit = {
    list: (): Connector[] => [
      {
        id: 'fixture',
        kind: 'folder',
        name: 'Test',
        createdAt: '2026-12-16',
        actions: [],
        sources: ['event', 'mail', 'file'],
      },
    ],
    recent: result,
    search: async (_term: string, options?: SearchOptions) => result(options),
    detail: async () => {
      throw Error('Must not read a detail')
    },
  }
  const first = await sourcesFor(kit, j, zone, controller.signal)
  assert.equal(first.meeting, 'choose')
  assert.deepEqual(
    first.items.map((m) => m.id),
    ['two', 'another'],
  )
  items = [early, late]
  const missing = await sourcesFor(kit, j, zone, controller.signal)
  assert.equal(missing.meeting, 'none')
  assert.deepEqual(missing.items, [])
  assert.deepEqual(calls, ['event', 'event'])
})

test('the published meeting request builds an editable brief for the right invitation with exact time, place and sources', async (t) => {
  const {
    store: s,
    worker,
    calls,
  } = await appFixture(t, async function* () {
    yield '# Invented title\n\n## Purpose\n\nCheck venue capacity [1].'
  })
  s.meta('preferences', { ...s.settings, timezone: zone })
  const today = zoned(Date.now(), zone).toPlainDate().toString().replaceAll('-', '')
  const dir = worker.kit.inboxPath
  const calendar = (id: string, time: string, title: string) =>
    writeFileSync(
      join(dir, id + '.ics'),
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Local//Test//EN',
        'BEGIN:VEVENT',
        'UID:' + id + '@example.org',
        'DTSTAMP:' + today + 'T010000Z',
        'DTSTART:' + today + 'T' + time + '00',
        'DTEND:' + today + 'T' + time.slice(0, 2) + '3000',
        'SUMMARY:' + title,
        'LOCATION:Orchard Room',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    )
  calendar('old', '1000', 'Unrelated private breakfast')
  calendar('target', '1400', 'Jacaranda launch review')
  writeFileSync(join(dir, 'proposal.md'), '# Jacaranda launch timeline\nRoom for 24 visitors.')
  writeFileSync(
    join(dir, 'j.eml'),
    [
      'Subject: Jacaranda launch pricing',
      'Date: ' + new Date().toUTCString(),
      'From: Priya <priya@example.org>',
      '',
      'Please confirm the stage plan.',
    ].join('\r\n'),
  )
  const send = async (text: string) => {
    const m = enqueue(s, { text, channel: mainId })
    worker.kick()
    await idle(s)
    const result = s.need('messages', m.id)
    assert.equal(result.status, 'done', result.error)
    return result
  }
  const none = await send('Prepare a brief for my 6 pm meeting.')
  assert.equal(s.need('tasks', none.task!).status, 'input')
  assert.equal(calls.length, 0)
  const m = await send(ask)
  assert.ok(m.artifact, m.text)
  assert.deepEqual(
    m.sources?.map((x) => x.kind),
    ['event', 'mail', 'file'],
  )
  assert.equal(s.need('tasks', m.task!).sourceId, m.sources?.[0].id)
  const content = version(s, m.artifact).body
  assert.match(content, /^# Jacaranda launch review/)
  assert.match(content, /2:00\s*pm – 2:30\s*pm.*Orchard Room.*\[1\]/i)
  assert.doesNotMatch(content, /Invented|breakfast/)
  const prompt = calls.at(-1)!.messages.at(-1)!.content
  assert.match(prompt, /24 visitors/)
  assert.match(prompt, /stage plan/)
  assert.doesNotMatch(prompt, /private breakfast/)
})
