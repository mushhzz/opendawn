import assert from 'node:assert/strict'
import { test } from 'node:test'
import { propose } from '../server/connectors/actions.ts'
import { actionPrompt, planAction, reviewSchema } from '../server/reviews.ts'
import type { Job } from '../server/store.ts'
import type { Connector } from '../shared/connectors.ts'

const zone = 'Australia/Melbourne'
const createdAt = '2031-08-03T00:00:00Z'
const calendar: Connector = {
  id: 'calendar',
  kind: 'apple',
  name: 'Apple Calendar',
  apple: 'calendar',
  appleStatus: 'connected',
  appleDestination: 'Local · Work',
  sources: ['event'],
  actions: ['create_event'],
  createdAt,
}
const reminders: Connector = {
  ...calendar,
  id: 'reminders',
  name: 'Apple Reminders',
  apple: 'reminders',
  appleDestination: 'Local · Errands',
  sources: ['reminder'],
  actions: ['create_reminder'],
}
const google: Connector = {
  id: 'google',
  kind: 'google',
  name: 'test@example.org',
  sources: ['event'],
  actions: ['create_event'],
  createdAt,
}
const inbox: Connector = {
  id: 'inbox',
  kind: 'folder',
  name: 'Inbox',
  builtin: 'inbox',
  sources: ['file'],
  actions: ['create_file'],
  createdAt,
}
const job = (text: string) => ({ id: 'job', compose: { text, channel: 'everything' } }) as Job
const plan = (text: string, providers: Connector[] = [google, inbox, calendar, reminders]) =>
  planAction(
    job(text),
    JSON.stringify({
      title: 'Collect paper',
      description: 'One box',
      notes: 'Scan receipt',
      minutes: 45,
      start: '2099-10-10T11:22:33',
      due: '2099-12-24',
      timeZone: 'America/New_York',
      connectorId: 'google',
      content: 'fallback',
    }),
    providers,
    [],
    zone,
  )

test('Apple actions require the matching live service, independently of Google and local file options', () => {
  for (const service of [calendar, reminders]) {
    const text =
      service === calendar
        ? 'Create an event in Apple Calendar on 2031-08-03 at 9:15 am'
        : 'Create an Apple Reminder to buy paper'
    for (const candidate of [
      undefined,
      { ...service, actions: [], appleDestination: undefined } as Connector,
      { ...service, appleStatus: 'offline' } as Connector,
      { ...service, appleStatus: 'denied' } as Connector,
    ]) {
      const providers = [google, inbox, service === calendar ? reminders : calendar]
      if (candidate) providers.push(candidate)
      assert.throws(() => plan(text, providers), /enable creation first/)
    }
  }
  assert.throws(
    () => plan('Schedule a meeting tomorrow at 3pm in Apple Calendar and invite test@example.org'),
    /invitations/,
  )
  assert.throws(() => plan('Add a recurring event to Apple Calendar tomorrow at 3pm'), /non-repeating/)
  assert.throws(() => plan('Add two reminders to Apple Reminders tomorrow'), /non-repeating/)
  assert.throws(() => plan('Create an Apple Reminder to collect paper every Tuesday'), /non-repeating/)
  assert.throws(() => plan('Create a weekly Apple Calendar meeting tomorrow at noon'), /non-repeating/)
  assert.equal(plan('Create an Apple Reminder to print the weekly report on Friday').type, 'create_reminder')
  assert.throws(
    () => plan('Create an event in Google Calendar and Apple Calendar tomorrow at 3pm'),
    /one calendar/,
  )
  assert.throws(
    () => plan('Create a Google Calendar event tomorrow at 3pm', [calendar, inbox]),
    /Google Calendar account/,
  )
  assert.throws(() => plan('Create an iCloud event tomorrow at 3pm', [google, inbox]), /enable creation first/)
  assert.throws(
    () => plan('Create a .ics event in Apple Calendar tomorrow at 4:30', [google, inbox]),
    /matching destination|enable creation first/,
  )
  const googleEvent = plan('Create an event in Google Calendar tomorrow at 3pm')
  assert.ok(googleEvent.type === 'create_event')
  assert.equal(googleEvent.connectorId, google.id)
  const meeting = plan('Schedule a meeting with Apple tomorrow at 3pm in Google Calendar')
  assert.ok(meeting.type === 'create_event')
  assert.equal(meeting.connectorId, google.id)
})

test('Apple chat scheduling rejects invalid dates and ambiguous local times until explicitly disambiguated', () => {
  assert.throws(() => plan('Create an Apple Reminder to buy paper on 2031-02-29'), /valid date/)
  assert.throws(() => plan('Create an Apple Reminder on 2028-10-01 at 2:30 am'), /does not exist/)
  assert.throws(() => plan('Create an Apple Calendar event on 2028-04-02 at 2:30 am'), /ambiguous/)
  const later = plan('Create an Apple Calendar event on 2028-04-02 at 2:30 am +10:00')
  assert.ok(later.type === 'create_event')
  assert.equal(later.start, '2028-04-02T02:30:00+10:00')
  const relative = plan('Create an Apple Calendar event in 2 hours')
  assert.ok(relative.type === 'create_event')
  assert.ok(Math.abs(Date.parse(relative.start) - Date.now() - 7_200_000) < 5_000)
  assert.doesNotThrow(() => propose(calendar, relative))
})

test('Apple planner takes scheduling and destination from the request, never model-invented fields', () => {
  const text = 'Create an Apple Reminder to buy paper'
  assert.match(actionPrompt(job(text), [reminders]), /\{"title":"\.\.\.","notes":""\}/)
  const undated = plan(text)
  assert.deepEqual(undated, {
    type: 'create_reminder',
    connectorId: reminders.id,
    title: 'Collect paper',
    notes: 'Scan receipt',
    due: undefined,
    timeZone: zone,
  })
  const dated = plan('Create an Apple Reminder to collect the quote on 2031-08-03')
  assert.ok(dated.type === 'create_reminder')
  assert.equal(dated.due, '2031-08-03')
  const timed = plan('Make an Apple Reminders entry to collect the quote on 2031-08-03 at 9:15 am')
  assert.ok(timed.type === 'create_reminder')
  assert.equal(timed.due, '2031-08-03T09:15:00+10:00')
  const timedEvent = plan('Create an Apple Calendar event on 2031-08-03 at 9:15 am for 20 minutes')
  assert.ok(timedEvent.type === 'create_event')
  assert.equal(timedEvent.connectorId, calendar.id)
  assert.equal(timedEvent.start, '2031-08-03T09:15:00+10:00')
  assert.equal(timedEvent.end, '2031-08-03T09:35:00+10:00')
  const day = plan('Create an all-day Apple Calendar event on 2031-08-03')
  assert.ok(day.type === 'create_event')
  assert.equal(day.start, '2031-08-03')
  assert.equal(day.end, '2031-08-04')
})

test('Apple signed payloads and previews cover every editable field, exclude invitations and reject extra operations', () => {
  const event = {
    type: 'create_event' as const,
    connectorId: calendar.id,
    title: ' Group meeting ',
    start: '2031-08-02T23:15Z',
    end: '2031-08-03T00:00Z',
    timeZone: zone,
    description: 'One\r\ntwo',
    location: 'Library',
    attendees: [],
  }
  const result = propose(calendar, event)
  assert.deepEqual(result.action, {
    type: 'create_event',
    connectorId: calendar.id,
    title: 'Group meeting',
    start: '2031-08-03T09:15:00+10:00',
    end: '2031-08-03T10:00:00+10:00',
    timeZone: zone,
    description: 'One\ntwo',
    location: 'Library',
  })
  assert.equal(
    result.preview,
    'Apple Calendar: Local · Work\nTitle: Group meeting\nStart: 2031-08-03T09:15:00+10:00\nEnd: 2031-08-03T10:00:00+10:00\nTime zone: Australia/Melbourne\nLocation: Library\nNo invitations\n\nNotes:\nOne\ntwo',
  )
  const reminder = {
    type: 'create_reminder' as const,
    connectorId: reminders.id,
    title: 'Pay rent',
    timeZone: zone,
    notes: 'Send receipt',
  }
  assert.equal(
    propose(reminders, reminder).preview,
    'Apple Reminders: Local · Errands\nTitle: Pay rent\nDue: No due date\nTime zone: Australia/Melbourne\n\nNotes:\nSend receipt',
  )
  assert.match(propose(reminders, { ...reminder, due: '2031-08-03' }).preview, /Due: 2031-08-03\n/)
  assert.throws(() => propose(calendar, { ...event, attendees: ['guest@example.org'] }), /guests/)
  assert.throws(() => propose(calendar, { ...event, start: '2031-08-03' }), /two dates/)
  assert.throws(() => propose(calendar, { ...event, end: event.start }), /end after/)
  assert.throws(() => propose(reminders, { ...reminder, notes: 'a'.repeat(4097) }), /4 KiB/)
  assert.throws(() => propose(reminders, { ...reminder, notes: 'a\u202eb' }), /direction/)
  assert.throws(() => propose(reminders, { ...reminder, title: 'one\ntwo' }), /one line/)
  assert.throws(() => propose(reminders, { ...reminder, due: '2031-02-29' }), /real date/)
  assert.throws(() => propose(reminders, { ...reminder, due: '0000-08-03' }), /valid Apple/)
  assert.throws(() => propose(reminders, { ...reminder, due: '2031-08-03T09:15:60+10:00' }), /valid Apple/)
  assert.throws(() => propose(reminders, { ...reminder, due: '2031-08-03T09:15' }), /offset/)
  assert.throws(() => propose(reminders, { ...reminder, due: '2031-08-03T09:15:30.012+10:00' }), /whole seconds/)
  assert.throws(() => propose({ ...reminders, appleDestination: undefined }, reminder), /Enable creation/)
  for (const [c, item] of [
    [calendar, event],
    [reminders, reminder],
  ] as const) {
    for (const extra of [
      { identifier: 'old' },
      { operation: 'delete' },
      { completed: true },
      { recurrence: 'daily' },
      { alarm: 15 },
      { url: 'https://example.org' },
      { target: 'B' },
    ]) {
      assert.equal(reviewSchema.safeParse({ ...item, ...extra }).success, false)
      assert.throws(() => propose(c, { ...item, ...extra }), /only a single/i)
    }
  }
})
