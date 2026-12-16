import { createHash, randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { z } from 'zod'
import type {
  AppleChangeOptions,
  AppleChangeRequest,
  AppleChangeReview,
  AppleService,
  SourceItem,
} from '../../shared/connectors.ts'
import { check, ConnectorError, singleLine } from './common.ts'
import { DATE, instant, zone } from './time.ts'
import { appleStamp } from './apple-actions.ts'

const stamp = z.string().min(10).max(25)
export const appleReceipt = z
  .object({
    nonce: z.string().uuid(),
    timeZone: z.string().min(1).max(100),
    start: stamp.optional(),
    end: stamp.optional(),
    due: stamp.optional(),
  })
  .strict()

export type NativeReceipt = z.infer<typeof appleReceipt>
export type ChangeCommand = ReturnType<typeof prepareAppleChange>
export const changedAppleItem = 'This item or its Apple access changed. Reopen the source on your Mac.'
const newTime = 'Choose a different, valid local time. Avoid skipped or repeated hours around daylight saving.'

/** A public digest identifies a particular receipt. Neither the session grant nor the native nonce leaves the server. */
export function appleOptions(item: SourceItem, receipt: NativeReceipt, grant: string): AppleChangeOptions {
  const { nonce, ...values } = receipt
  const timeZone = zone(receipt.timeZone)
  const same = (original?: string, current?: string) => {
    if (!original || !current) return !original && !current
    return (
      appleStamp(original, timeZone) === original &&
      (DATE.test(original)
        ? original === current
        : !DATE.test(current) && instant(original, timeZone) === instant(current, timeZone))
    )
  }
  check(
    (item.kind === 'event' && values.start && values.end && !values.due) ||
      (item.kind === 'reminder' && !values.start && !values.end),
    changedAppleItem,
    'denied',
  )
  check(
    same(values.start, item.start) && same(values.end, item.end) && same(values.due, item.due),
    changedAppleItem,
    'denied',
  )
  const revision = createHash('sha256')
    .update(JSON.stringify([grant, nonce, item.connectorId, item.id, item.title, values]))
    .digest('base64url')
  return { ...values, revision }
}

function nextTimes(prior: AppleChangeOptions, input: string) {
  const base = prior.start || prior.due
  const allDay = !base || DATE.test(base)
  const timeZone = prior.timeZone
  try {
    if (allDay) {
      check(DATE.test(input), newTime)
      const day = Temporal.PlainDate.from(input)
      check(day.toString() === input && day.year > 0 && input !== base, newTime)
      if (!prior.start || !prior.end) return { due: input }
      const duration = Temporal.PlainDate.from(prior.start).until(Temporal.PlainDate.from(prior.end))
      const end = day.add(duration).toString()
      check(DATE.test(end) && end > input, newTime)
      return { start: input, end }
    }
    check(/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::[0-5]\d)?$/.test(input), newTime)
    const local = Temporal.PlainDateTime.from(input)
    const value = local.toZonedDateTime(timeZone, { disambiguation: 'reject' }).toInstant()
    const next = appleStamp(value.toString(), timeZone)
    check(next !== base, newTime)
    if (!prior.start || !prior.end) return { due: next }
    const duration = instant(prior.end, timeZone) - instant(prior.start, timeZone)
    check(duration > 0, newTime)
    return { start: next, end: appleStamp(value.add({ milliseconds: duration }).toString(), timeZone) }
  } catch {
    throw new ConnectorError(allDay ? 'Choose a different, valid calendar date.' : newTime)
  }
}

function timing(values: { start?: string; end?: string; due?: string }, timeZone: string) {
  return [
    ...(values.start && values.end
      ? ['Start: ' + values.start, (DATE.test(values.end) ? 'End (exclusive): ' : 'End: ') + values.end]
      : ['Due: ' + (values.due || 'No due date')]),
    'Time zone: ' + timeZone,
  ].join('\n')
}

export function prepareAppleChange(
  service: AppleService,
  destination: string,
  grant: string,
  item: SourceItem,
  receipt: NativeReceipt,
  input: AppleChangeRequest,
) {
  const options = appleOptions(item, receipt, grant)
  check(input.revision === options.revision, changedAppleItem, 'denied')
  const event = service === 'calendar'
  check(item.kind === (event ? 'event' : 'reminder') && !item.attendees?.length, changedAppleItem, 'denied')
  const before = [
    (event ? 'Apple Calendar: ' : 'Apple Reminders: ') + destination,
    'Title: ' + singleLine(item.title, 500, 'Apple title'),
    timing(options, options.timeZone),
  ].join('\n')
  const times = input.operation === 'reschedule' ? nextTimes(options, input.next) : undefined
  const after = times
    ? timing(times, options.timeZone) + '\nAll other details stay the same.'
    : event
      ? 'Delete this event from the local calendar.'
      : 'Delete this reminder from the local list.'
  const review: AppleChangeReview = {
    id: randomUUID(),
    operation: input.operation,
    service,
    before,
    after,
    expiresAt: Date.now() + 120_000,
  }
  const action = { operation: input.operation, receipt: receipt.nonce, connectorId: item.connectorId, ...times }
  return { review, grant, key: item.id, action, preview: 'Before\n' + before + '\n\nAfter\n' + after }
}
