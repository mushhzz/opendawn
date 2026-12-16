import { parentPort } from 'node:worker_threads'
import { createHash } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import ICAL from 'ical.js'
import type { SourceItem } from '../../shared/connectors.ts'
import type { CalendarRequest, CalendarResponse, DocumentRequest } from './parser.ts'
import { basicItem, clip, compact, matches, snippet, stringValue } from './common.ts'
import { bounds, inRange, instant, order } from './time.ts'

/** Many calendar exports contain an IANA TZID but omit VTIMEZONE. Preserve wall time across DST. */
function dateValue(value: ICAL.Time, tzid: string, fallback: string) {
  if (value.isDate) return value.toString()
  if (value.zone.tzid !== 'floating') return new Date(value.toUnixTime() * 1000).toISOString()
  const wall = Temporal.PlainDateTime.from(value.toString())
  return new Date(wall.toZonedDateTime(tzid || fallback).epochMilliseconds).toISOString()
}

function calendar({ text, path, connector, search, detail }: CalendarRequest): CalendarResponse {
  const root = new ICAL.Component(ICAL.parse(text))
  const events = root.getAllSubcomponents('vevent')
  const exceptions = new Map<string, ICAL.Component[]>()
  const uid = (event: ICAL.Component) => stringValue(event.getFirstPropertyValue('uid'))
  for (const event of events) {
    if (!event.hasProperty('recurrence-id')) continue
    const key = uid(event)
    const list = exceptions.get(key) || []
    list.push(event)
    exceptions.set(key, list)
  }
  let invalid = root.name !== 'vcalendar'
  const items: SourceItem[] = []
  const { from, until } = bounds(search, 'event')
  // Skip unrelated unbounded series on a detail read. Sequence numbers are unstable across reexports.
  const targetSeries = detail ? JSON.parse(detail)[1] : undefined
  let budget = 24_000
  let truncated = false
  for (const [index, component] of events.entries()) {
    if (component.hasProperty('recurrence-id') || component.getFirstPropertyValue('status') === 'CANCELLED')
      continue
    try {
      const key = uid(component) || '#' + index
      const series = createHash('sha256').update(key).digest('base64url')
      if (targetSeries && targetSeries !== series) continue
      const event = new ICAL.Event(component, { exceptions: exceptions.get(key) || [] })
      const recurring = event.isRecurring()
      const iter = recurring ? event.iterator() : undefined
      while (budget-- > 0) {
        const occurrence = iter ? iter.next() : event.startDate
        if (!occurrence) break
        const id = JSON.stringify([path, series, search.timeZone, recurring ? occurrence.toString() : ''])
        if (detail && id !== detail) {
          if (!recurring) break
          continue
        }
        const result = recurring
          ? event.getOccurrenceDetails(occurrence)
          : { item: event, startDate: event.startDate, endDate: event.endDate }
        const { item, startDate, endDate } = result
        const tzid = (field: string) => stringValue(item.component.getFirstProperty(field)?.getParameter('tzid'))
        const startZone = tzid('dtstart')
        const start = dateValue(startDate, startZone, search.timeZone)
        const date = instant(start, search.timeZone)
        const end = dateValue(endDate || startDate, tzid('dtend') || startZone, search.timeZone)
        if (!detail && recurring && until !== undefined && date >= until && item === event) break
        if (!detail && recurring && from !== undefined && instant(end, search.timeZone) < from) continue
        if (item.component.getFirstPropertyValue('status') !== 'CANCELLED') {
          const location = clip(compact(item.location || ''), 500)
          const body = clip(item.description || '', 128 * 1024)
          const source: SourceItem = {
            ...basicItem(connector, 'event', id),
            title: clip(compact(item.summary || ''), 512) || 'Untitled event',
            path,
            date: new Date(date).toISOString(),
            start,
            end,
            allDay: startDate.isDate,
            location,
            body,
            snippet: snippet([location, body].filter(Boolean).join(' · ')),
            attendees: item.attendees
              .slice(0, 32)
              .map((attendee) => clip(stringValue(attendee.getFirstValue()).replace(/^mailto:/i, ''), 256)),
          }
          if (detail) return { items: [source], invalid: false, truncated: false }
          if (inRange(source, search) && matches(search.query, source)) {
            delete source.body
            items.push(source)
          }
          if (items.length >= 512) {
            truncated = true
            break
          }
        }
        if (!recurring || detail) break
      }
    } catch {
      invalid = true
    }
    if (budget <= 0 || items.length >= 512) {
      truncated = true
      break
    }
  }
  items.sort((a, b) => order(a, b, search.now))
  return { items: items.slice(0, search.limit), truncated: truncated || items.length > search.limit, invalid }
}

parentPort?.on('message', async (input: CalendarRequest | DocumentRequest) => {
  try {
    if (input.type === 'calendar') {
      parentPort!.postMessage(calendar(input))
      return
    }
    const { pdfText, officeText } = await import('../files.ts')
    const bytes = Buffer.from(input.data)
    const text = input.type === 'pdf' ? await pdfText(bytes) : officeText(bytes)
    parentPort!.postMessage(text.trim() ? clip(text.trim(), 100_000) : null)
  } catch {
    parentPort!.postMessage(null)
  }
})
