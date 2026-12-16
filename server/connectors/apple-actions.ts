import { Temporal } from '@js-temporal/polyfill'
import type { Connector, ConnectorAction, ConnectorProposal } from '../../shared/connectors.ts'
import { check, singleLine } from './common.ts'
import { DATE, instant, zone } from './time.ts'

export function appleStamp(value: string, timeZone: string) {
  instant(value, timeZone)
  check(!value.startsWith('0000-') && !/T\d\d:\d\d:60/i.test(value), 'Choose a valid Apple date and time.')
  if (DATE.test(value)) return value
  const at = Temporal.Instant.from(value)
  check(at.epochNanoseconds % 1_000_000_000n === 0n, 'Use whole seconds for Apple dates.')
  const canonical = at
    .toZonedDateTimeISO(timeZone)
    .toString({ timeZoneName: 'never', calendarName: 'never', smallestUnit: 'second' })
  check(canonical.length === 25 && !canonical.startsWith('0000-'), 'Choose a valid Apple date and time.')
  return canonical
}

function notes(value: unknown) {
  if (value === undefined || value === '') return
  check(
    typeof value === 'string' &&
      value.isWellFormed() &&
      Buffer.byteLength(value) <= 4096 &&
      !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Bidi_Control}]/u.test(value),
    'Use plain text notes up to 4 KiB without direction controls.',
  )
  return value.replace(/\r\n?/g, '\n')
}

/** The Mac independently renders these same labels from the exact normalized fields and verifies the preview. */
export function appleProposal(
  c: Connector,
  raw: ConnectorAction,
): Pick<ConnectorProposal, 'title' | 'preview' | 'action'> {
  check(c.appleDestination && c.appleStatus === 'connected', 'Enable creation in the Mac app first.', 'denied')
  check(
    (raw.type === 'create_event' && c.apple === 'calendar') ||
      (raw.type === 'create_reminder' && c.apple === 'reminders'),
    'Choose the matching Apple service.',
    'denied',
  )
  const { connectorId, type } = raw
  const title = singleLine(raw.title, 500, 'title')
  const timeZone = zone(raw.timeZone)
  check(title.isWellFormed(), 'Use a valid title.')
  const allowed = [
    'type',
    'connectorId',
    'title',
    'timeZone',
    ...(type === 'create_event' ? ['start', 'end', 'description', 'location', 'attendees'] : ['notes', 'due']),
  ]
  check(
    Object.keys(raw).every((key) => allowed.includes(key)),
    'Only a single new Apple item is supported.',
  )
  if (type === 'create_reminder') {
    const due = raw.due === undefined ? undefined : appleStamp(raw.due, timeZone)
    const text = notes(raw.notes)
    const preview = [
      'Apple Reminders: ' + c.appleDestination,
      'Title: ' + title,
      'Due: ' + (due ?? 'No due date'),
      'Time zone: ' + timeZone,
      ...(text ? ['', 'Notes:', text] : []),
    ].join('\n')
    return {
      title: 'Create Apple reminder',
      preview,
      action: { type, connectorId, title, timeZone, due, notes: text },
    }
  }
  check(
    raw.attendees === undefined || (Array.isArray(raw.attendees) && !raw.attendees.length),
    'Apple Calendar creation does not support guests or email invitations.',
  )
  const start = appleStamp(raw.start, timeZone)
  const end = appleStamp(raw.end, timeZone)
  check(
    DATE.test(start) === DATE.test(end) && instant(start, timeZone) < instant(end, timeZone),
    'Choose an end after the start. Use two dates or two timestamps.',
  )
  const location = raw.location ? singleLine(raw.location, 500, 'location') : undefined
  check(!location || location.isWellFormed(), 'Use a valid location.')
  const description = notes(raw.description)
  const preview = [
    'Apple Calendar: ' + c.appleDestination,
    'Title: ' + title,
    'Start: ' + start,
    (DATE.test(end) ? 'End (exclusive): ' : 'End: ') + end,
    'Time zone: ' + timeZone,
    ...(location ? ['Location: ' + location] : []),
    'No invitations',
    ...(description ? ['', 'Notes:', description] : []),
  ].join('\n')
  return {
    title: 'Create Apple calendar event',
    preview,
    action: { type, connectorId, title, timeZone, start, end, location, description },
  }
}
