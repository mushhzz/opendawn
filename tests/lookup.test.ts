import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workspace, job, appFixture, idle } from './harness.ts'
import { lookupWindow, needsSources, sourcesFor } from '../server/lookup.ts'
import { assemble } from '../server/context.ts'
import type { Connector, SourceItem, SearchOptions } from '../shared/connectors.ts'
import { agendaRequest } from '../server/calendar-query.ts'
import { enqueue } from '../server/intent.ts'
import { mainId } from '../shared/app.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zoned } from '../server/time.ts'
import { agenda } from '../server/structured.ts'

const zone = 'Australia/Melbourne'
const signal = new AbortController().signal
const item = (id: string, kind: SourceItem['kind'], title: string): SourceItem => ({
  id,
  kind,
  title,
  snippet: title + ' snippet',
  date: '2026-12-16T23:00:00Z',
  connectorId: 'local',
  source: 'Examples',
})
const event = {
  ...item('invite', 'event', 'Jacaranda launch review'),
  start: '2026-12-16T23:00:00Z',
  end: '2026-12-16T23:30:00Z',
  location: 'Boardroom',
}
const records = [
  event,
  item('note', 'file', 'Jacaranda launch proposal'),
  item('letter', 'mail', 'Jacaranda cost update'),
  item('unrelated', 'mail', 'Unrelated personal note'),
]
function connectors(failure = false) {
  const calls: { term: string; options: SearchOptions }[] = []
  const lookup = async (term: string, options: SearchOptions = {}) => {
    calls.push({ term, options })
    const failed = options.kind === 'file' && failure
    return {
      items: failed
        ? []
        : records.filter((i) => i.kind === options.kind && i.title.toLowerCase().includes(term.toLowerCase())),
      errors: failed ? [{ connectorId: 'local', message: 'Could not open folder.' }] : [],
      truncated: false,
    }
  }
  return {
    list: (): Connector[] => [
      {
        kind: 'folder',
        id: 'local',
        name: 'Local inbox',
        createdAt: '2026-01-01',
        sources: ['event', 'file', 'mail'],
        actions: [],
      },
    ],
    detail: async (id: string) => {
      const record = records.find((r) => r.id === id)!
      return { ...record, body: 'Full ' + record.title }
    },
    recent: (options?: SearchOptions) => lookup('', options),
    search: lookup,
    calls,
  }
}

test('how-to questions do not read a personal account merely because it is the topic', (t) => {
  const s = workspace(t)
  for (const text of [
    'Can you show me how to fix my email?',
    'Could you please tell me how to share my calendar?',
    'How do I search my files?',
    'How can we connect our inbox?',
    'Please teach me how to organise my notes.',
  ])
    assert.equal(needsSources(job(s, text)), false, text)
  for (const text of ['Show me my email', 'Can you show me my calendar?', 'What is in my inbox?'])
    assert.equal(needsSources(job(s, text)), true, text)
  assert.equal(needsSources(job(s, 'Show me how to answer this email.', 'answer', { sourceId: 'letter' })), true)
})

test('meeting pre-read uses a selected event and matching correspondence and documents, excluding unrelated items', async (t) => {
  const s = workspace(t)
  const j = job(
    s,
    'Prepare a concise agenda for this meeting using its details, related email and files.',
    'artifact',
    { sourceId: event.id, kind: 'document' },
  )
  const fixture = connectors()
  const sources = await sourcesFor(fixture, j, zone, signal)
  assert.deepEqual(
    sources.items.map((i) => i.id),
    ['invite', 'letter', 'note'],
  )
  assert.ok(
    fixture.calls.every(
      ({ term, options }) => term.toLowerCase().startsWith('jacaranda') && options.kind !== 'event',
    ),
  )
  assert.equal(
    fixture.calls.some((c) => !c.term),
    false,
  )
  const request = assemble(s, j, sources).messages.at(-1)!.content
  assert.match(request, /Full Jacaranda cost update/)
  assert.match(request, /Full Jacaranda launch proposal/)
  assert.doesNotMatch(request, /Unrelated personal/)
  const output = agenda(sources.items, zone, 0)
  assert.match(output, /Thursday, 17 Dec|Thursday, Dec 17/)
  assert.match(output, /10:00\sAM – 10:30\sAM.*Boardroom.*\[1\]/)
})
test('multi-source request reports a failed connector without discarding the successful lookups', async (t) => {
  const s = workspace(t),
    fixture = connectors(true)
  const j = job(s, 'Prepare me for my Jacaranda meeting with related email and files.')
  const results = await sourcesFor(fixture, j, zone, signal)
  assert.deepEqual(
    results.items.map((i) => i.id),
    ['invite', 'letter'],
  )
  assert.equal(results.errors.length, 1)
  assert.match(assemble(s, j, results).messages.at(-1)!.content, /incomplete coverage/)
})
test('a single selected record stays selected unless broader context is requested', async (t) => {
  const s = workspace(t),
    fixture = connectors()
  const j = job(s, 'Draft a reply to this email.', 'action', { sourceId: 'letter' })
  const results = await sourcesFor(fixture, j, zone, signal)
  assert.deepEqual(
    results.items.map((i) => i.id),
    ['letter'],
  )
  assert.equal(fixture.calls.length, 0)
})
test('a specific empty search does not silently substitute other recent records', async (t) => {
  const s = workspace(t),
    fixture = connectors()
  const results = await sourcesFor(fixture, job(s, 'Search my inbox for "Absent vendor".'), zone, signal)
  assert.deepEqual(results.items, [])
  assert.equal(fixture.calls.length, 1)
  assert.equal(fixture.calls[0].term, 'Absent vendor')
})
test('no implicit connected data for generic questions, file templates or requests that forbid access', (t) => {
  const s = workspace(t)
  for (const text of [
    'Create a spreadsheet with columns for project, title, date and notes.',
    'Prepare a deck about running meetings.',
    'Design a calendar app.',
    'Create a new meeting agenda template.',
    'Create a report from my inbox without reading my email.',
  ]) {
    assert.equal(needsSources(job(s, text, 'artifact')), false, text)
  }
  for (const text of [
    'Can you access my email without checking my inbox?',
    'What is the speed of sound?',
    'What is a good meeting duration?',
    'How do I reply to an email?',
    'Write a poem about last week.',
    'What is a good meeting duration? Do not use my connected apps.',
  ]) {
    assert.equal(needsSources(job(s, text)), false, text)
  }
  assert.equal(needsSources(job(s, 'Summarize the attached notes.', 'answer', { attachments: ['x'] })), false)
  assert.equal(needsSources(job(s, 'Draft an email to Alex about the new logo.', 'action')), false)
  assert.equal(needsSources(job(s, 'Summarize my meeting notes', 'session')), false)
  for (const text of [
    'What’s in my inbox?',
    'Summarize my recent files.',
    'Read my calendar for tomorrow.',
    'Any new emails?',
    'Which of my reminders are overdue?',
  ]) {
    assert.equal(needsSources(job(s, text)), true, text)
  }
})
test('event search date boundaries are half-open days in the workspace timezone', () => {
  const now = Date.parse('2026-12-16T23:00:00Z')
  for (const [text, from, until] of [
    ['today', '2026-12-17', '2026-12-18'],
    ['tomorrow', '2026-12-18', '2026-12-19'],
    ['last week', '2026-12-07', '2026-12-14'],
    ['next week', '2026-12-21', '2026-12-28'],
    ['today and tomorrow', '2026-12-17', '2026-12-19'],
  ])
    assert.deepEqual(lookupWindow(text, zone, now), { from, until, timeZone: zone })
  assert.equal(lookupWindow('My day', zone, Date.parse('2026-12-17T07:00Z'), true).until, '2026-12-19')
  assert.equal(lookupWindow('Today only', zone, Date.parse('2026-12-17T07:00Z'), true).until, '2026-12-18')
})

test('straight agenda requests stay local while filters and open ended questions still reach the assistant', (t) => {
  const s = workspace(t)
  const now = Date.parse('2026-12-16T23:00:00Z')
  for (const [question, from, until] of [
    ['What is on my schedule today?', '2026-12-17', '2026-12-18'],
    ['Show me my calendar for tomorrow.', '2026-12-18', '2026-12-19'],
    ['Any appointments next week?', '2026-12-21', '2026-12-28'],
    ['What meetings do I have on Friday?', '2026-12-18', '2026-12-19'],
    ['List my meetings on December 26.', '2026-12-26', '2026-12-27'],
    ['What is my next event?', '2026-12-17', '2026-12-31'],
    ['What does my agenda look like?', '2026-12-17', '2026-12-18'],
  ]) {
    assert.equal(agendaRequest(question), true, question)
    assert.equal(needsSources(job(s, question)), true, question)
    assert.deepEqual(lookupWindow(question, zone, now), { from, until, timeZone: zone }, question)
  }
  for (const q of [
    'What’s on my agenda and in my inbox?',
    'Show me all my meetings with Alex.',
    'What are my most important meetings?',
    'Which days are busy on my calendar?',
    'Do not access my calendar.',
    'What’s a calendar?',
    'Give me my morning brief.',
  ])
    assert.equal(agendaRequest(q), false, q)
})

test('a date-specific request returns only that day, anchored in the local zone, with no model call', async (t) => {
  const { worker, store: s, calls } = await appFixture(t)
  s.meta('preferences', { ...s.settings, timezone: zone })
  const today = zoned(Date.now(), zone).toPlainDate()
  worker.kit.connectInbox(true)
  for (const [day, summary] of ['Inbound shipments', 'Review the proposal', 'Saturday lunch'].entries()) {
    const date = today.add({ days: day }).toString().replaceAll('-', '')
    writeFileSync(
      join(worker.kit.examplesPath, day + '.ics'),
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//OpenDawn//Synthetic//EN',
        'BEGIN:VEVENT',
        'UID:' + day + '@example.org',
        'DTSTAMP:' + date + 'T000000Z',
        'DTSTART:' + date + 'T094500',
        'DTEND:' + date + 'T101500',
        'SUMMARY:' + summary,
        'LOCATION:North Hall',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    )
  }
  const out = enqueue(s, { channel: mainId, text: 'What’s on my calendar tomorrow?' })
  worker.kick()
  await idle(s)
  const response = s.need('messages', out.id)
  assert.equal(response.status, 'done', response.error)
  assert.match(response.text, /9:45\sAM – 10:15\sAM.*Review the proposal.*North Hall.*\[1\]/)
  assert.doesNotMatch(response.text, /Inbound shipments|Saturday lunch/)
  assert.equal(response.sources?.length, 1)
  const empty = enqueue(s, {
    channel: mainId,
    text: 'List my meetings on ' + today.add({ days: 8 }).toString() + '.',
  })
  worker.kick()
  await idle(s)
  assert.match(s.need('messages', empty.id).text, /didn’t find matching events/)
  assert.equal(calls.length, 0)
})
