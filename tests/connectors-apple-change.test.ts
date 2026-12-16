import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appleOptions, prepareAppleChange, type NativeReceipt } from '../server/connectors/apple-change.ts'
import type { SourceItem } from '../shared/connectors.ts'

const timeZone = 'Australia/Melbourne'
const service = 'calendar'
const grant = randomUUID()
const destination = 'On My Mac · Schedule'
const event: SourceItem = {
  id: 'record-1',
  connectorId: 'calendar-one',
  kind: 'event',
  source: 'Apple Calendar',
  title: 'Tea with friends',
  start: '2026-09-29T20:00:00Z',
  end: '2026-09-29T21:00:00Z',
  date: '2026-09-29T20:00:00Z',
  snippet: '',
}
const receipt: NativeReceipt = {
  nonce: randomUUID(),
  timeZone,
  start: '2026-09-30T06:00:00+10:00',
  end: '2026-09-30T07:00:00+10:00',
}
const active = appleOptions(event, receipt, grant)
const move = (next: string, item = event, proof = receipt) =>
  prepareAppleChange(service, destination, grant, item, proof, {
    operation: 'reschedule',
    sourceId: 'signed-id',
    revision: active.revision,
    next,
  })

test('moving a timed Apple event preserves its exact duration across the daylight saving boundary', () => {
  const command = move('2026-10-04T01:30')
  assert.deepEqual(command.action, {
    operation: 'reschedule',
    connectorId: event.connectorId,
    receipt: receipt.nonce,
    start: '2026-10-04T01:30:00+10:00',
    end: '2026-10-04T03:30:00+11:00',
  })
  assert.match(command.review.before, /Tea with friends\nStart: 2026-09-30T06:00:00\+10:00/)
  assert.match(command.review.after, /End: 2026-10-04T03:30:00\+11:00/)
  assert.equal(command.preview, 'Before\n' + command.review.before + '\n\nAfter\n' + command.review.after)
  assert.ok(!JSON.stringify(command.review).includes(grant))
  assert.ok(!JSON.stringify(command.review).includes(receipt.nonce))
  assert.ok(!JSON.stringify(active).includes(receipt.nonce))
  for (const value of [
    '2026-10-04T02:30',
    '2026-04-05T02:30',
    '2026-09-30T06:00',
    '2026-09-30',
    '2026-02-30T09:25',
    '2026-09-30T12:00:00Z',
    '2026-09-30T12:00+10:00',
  ])
    assert.throws(() => move(value), /valid local time/)
})

test('a review is bound to one unchanged record, selected service, grant and receipt', () => {
  for (const item of [
    { ...event, id: 'other' },
    { ...event, title: 'renamed' },
    { ...event, connectorId: 'different' },
    { ...event, start: '2026-09-29T19:59:00Z' },
    { ...event, attendees: ['somebody@example.org'] },
    { ...event, kind: 'reminder' as const },
  ]) {
    assert.throws(() => move('2026-12-20T09:30', item), /item or its Apple access changed/)
  }
  assert.throws(
    () => move('2026-11-29T11:00', event, { ...receipt, nonce: randomUUID() }),
    /item or its Apple access changed/,
  )
  const input = { operation: 'delete' as const, revision: active.revision, sourceId: 'signed-id' }
  assert.throws(
    () => prepareAppleChange('reminders', destination, grant, event, receipt, input),
    /item or its Apple access changed/,
  )
  assert.throws(
    () => prepareAppleChange(service, destination, randomUUID(), event, receipt, input),
    /item or its Apple access changed/,
  )
  const deletion = prepareAppleChange(service, destination, grant, event, receipt, input)
  assert.deepEqual(Object.keys(deletion.action).sort(), ['connectorId', 'operation', 'receipt'])
  assert.equal(deletion.review.after, 'Delete this event from the local calendar.')
})

test('moving an all-day event preserves civil dates and the exclusive end, including a 23-hour day', () => {
  const item = { ...event, start: '2026-10-04', end: '2026-10-06', allDay: true }
  const original = { ...receipt, start: item.start, end: item.end }
  const options = appleOptions(item, original, grant)
  const change = (next: string) =>
    prepareAppleChange(service, destination, grant, item, original, {
      operation: 'reschedule',
      next,
      revision: options.revision,
      sourceId: 'signed-id',
    })
  const result = change('2026-10-09')
  assert.match(result.review.after, /Start: 2026-10-09\nEnd \(exclusive\): 2026-10-11/)
  for (const value of ['2026-10-04', '2026-02-29', '2026-10-09T09:00'])
    assert.throws(() => change(value), /valid calendar date/)
})

test('reminder rescheduling can add a civil due date and preserves timed reminders', () => {
  const item: SourceItem = {
    id: 'one',
    connectorId: 'a',
    title: 'Visit the market',
    kind: 'reminder',
    source: 'Apple Reminders',
    date: event.date,
    snippet: '',
  }
  const proof = { nonce: randomUUID(), timeZone }
  const options = appleOptions(item, proof, grant)
  const result = prepareAppleChange('reminders', destination, grant, item, proof, {
    operation: 'reschedule',
    sourceId: 'signed-id',
    revision: options.revision,
    next: '2027-02-09',
  })
  assert.match(result.review.before, /Due: No due date/)
  assert.match(result.review.after, /Due: 2027-02-09/)
  const timed = { ...item, due: '2026-09-29T20:00:00Z' }
  const prior = { ...proof, due: '2026-09-30T06:00:00+10:00' }
  const change = prepareAppleChange('reminders', destination, grant, timed, prior, {
    operation: 'reschedule',
    sourceId: 'signed-id',
    revision: appleOptions(timed, prior, grant).revision,
    next: '2026-11-09T17:45',
  })
  assert.match(change.review.after, /Due: 2026-11-09T17:45:00\+11:00/)
})
