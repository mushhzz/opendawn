import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseMessage } from '../server/connectors/mail.ts'
import { initialDraft, reviewAction, timeChoices, toggleAllDay, toolArgs } from '../src/plugins/reviewForm.ts'
import { localMessage } from '../src/plugins/mailDraft.ts'
import type { Connector } from '../shared/connectors.ts'

const zone = 'Australia/Melbourne'
const account: Connector = {
  id: 'fixture',
  kind: 'google',
  name: 'person@example.com',
  sources: ['mail', 'event'],
  actions: ['send_email', 'create_event'],
  createdAt: '2026-01-01T00:00:00Z',
}
const extensions = ['.txt', '.md']

test('review keeps local drafts local, enforces a valid explicit sender, and downloads Unicode email', async () => {
  const draft = initialDraft({ type: 'send_email' }, zone)
  assert.ok(draft.type === 'send_email')
  draft.body = 'First line.\nCafé and sushi 🍣.\nCheers.'
  assert.equal(reviewAction(draft, [account], extensions).type, 'draft_email')
  draft.subject = 'An email with a long subject — こんにちは 🌿 '.repeat(6).trim()
  draft.to = 'someone@example.com, someone@example.com; other@example.com'
  draft.cc = 'cc@example.com'
  draft.connectorId = 'missing'
  assert.throws(() => reviewAction(draft, [account], extensions), /connected account/)
  draft.connectorId = account.id
  assert.deepEqual(reviewAction(draft, [account], extensions), {
    type: 'send_email',
    connectorId: account.id,
    to: ['someone@example.com', 'other@example.com'],
    cc: ['cc@example.com'],
    subject: draft.subject,
    body: draft.body,
  })
  const source = localMessage(draft)
  assert.match(source, /X-Unsent: 1\r\n/)
  assert.match(source, /Cc: cc@example.com\r\n/)
  const parsed = await parseMessage(Buffer.from(source), '2026-01-01T00:00:00Z')
  assert.equal(parsed.title, draft.subject)
  assert.deepEqual(parsed.to, ['someone@example.com', 'other@example.com'])
  assert.equal(parsed.body, draft.body)
  assert.throws(() => localMessage({ ...draft, subject: 'Forged\r\nBcc: ghost@example.com' }), /single line/)
  assert.throws(() => localMessage({ ...draft, to: 'name@example.com\r\nBcc: ghost@example.com' }), /plain email/)
})

test('calendar editing shows an inclusive last day and preserves the provider’s exclusive end date', () => {
  const draft = initialDraft({}, 'America/Los_Angeles', {
    type: 'create_event',
    timeZone: zone,
    connectorId: account.id,
    title: 'Offsite',
    start: '2026-10-03',
    end: '2026-10-05',
    attendees: ['name@example.com'],
  })
  assert.ok(draft.type === 'create_event')
  assert.equal(draft.start, '2026-10-03')
  assert.equal(draft.end, '2026-10-04')
  assert.equal(draft.timeZone, zone)
  const action = reviewAction(draft, [account], extensions)
  assert.ok(action.type === 'create_event')
  assert.equal(action.end, '2026-10-05')
  assert.deepEqual(action.attendees, ['name@example.com'])
  const timed = toggleAllDay(draft)
  assert.equal(timed.start, '2026-10-03T09:00')
  const converted = reviewAction(timed, [account], extensions)
  assert.ok(converted.type === 'create_event')
  assert.equal(converted.start, '2026-10-03T09:00:00+10:00')
  assert.equal(converted.end, '2026-10-04T09:30:00+11:00')
  assert.equal(toggleAllDay({ ...timed, end: '2026-10-04T00:00' }).end, '2026-10-03')
  assert.throws(() => reviewAction({ ...draft, end: '2026-10-02' }, [account], extensions), /last day/)
})

test('ambiguous meeting times require explicit offsets, existing repeated times survive edits, DST gaps fail', () => {
  assert.equal(timeChoices('2026-10-04T02:15', zone).length, 0)
  assert.deepEqual(
    timeChoices('2026-04-05T02:15', zone).map((t) => t.offset),
    ['+11:00', '+10:00'],
  )
  const draft = initialDraft({}, 'UTC', {
    type: 'create_event',
    timeZone: zone,
    connectorId: account.id,
    title: 'DST',
    start: '2026-04-05T02:15:00+11:00',
    end: '2026-04-05T02:15:00+10:00',
  })
  assert.ok(draft.type === 'create_event')
  assert.equal(draft.start, draft.end)
  const repeat = reviewAction(draft, [account], extensions)
  assert.ok(repeat.type === 'create_event')
  assert.equal(repeat.start, '2026-04-05T02:15:00+11:00')
  assert.equal(repeat.end, '2026-04-05T02:15:00+10:00')
  assert.throws(() => reviewAction({ ...draft, startOffset: undefined }, [account], extensions), /twice/)
  assert.throws(
    () => reviewAction({ ...draft, start: '2026-10-04T02:15' }, [account], extensions),
    /doesn’t exist/,
  )
})

test('file, browser and MCP review reject unsafe or mismatched inputs before a proposal is created', () => {
  const folder: Connector = {
    id: 'notes',
    kind: 'folder',
    name: 'Notes',
    sources: ['file'],
    actions: ['create_file'],
    createdAt: account.createdAt,
  }
  const tool: Connector = {
    id: 'server',
    kind: 'mcp',
    name: 'Sample',
    sources: ['tool'],
    actions: ['call_tool'],
    createdAt: account.createdAt,
    tools: [{ name: 'read_schedule', description: '', inputSchema: {} }],
  }
  const file = initialDraft({ type: 'create_file', connector: 'notes' }, zone)
  assert.ok(file.type === 'create_file')
  for (const filename of ['../secret.md', 'track.pdf', '.hidden.txt', 'folder/new.txt']) {
    assert.throws(() => reviewAction({ ...file, filename }, [folder], extensions), /file name/)
  }
  assert.deepEqual(reviewAction({ ...file, filename: 'notes.md' }, [folder], extensions), {
    type: 'create_file',
    connectorId: 'notes',
    filename: 'notes.md',
    content: '',
  })
  assert.throws(
    () => reviewAction({ type: 'open_browser', url: 'http://localhost:4417' }, [], extensions),
    /public/,
  )
  assert.deepEqual(reviewAction({ type: 'open_browser', url: 'example.org' }, [], extensions), {
    type: 'open_browser',
    url: 'https://example.org/',
  })
  const form = initialDraft({ type: 'call_tool', connector: 'server', tool: 'read_schedule' }, zone)
  assert.ok(form.type === 'call_tool')
  assert.deepEqual(reviewAction({ ...form, args: '{"when":"tomorrow"}' }, [tool], extensions), {
    type: 'call_tool',
    connectorId: 'server',
    tool: 'read_schedule',
    args: { when: 'tomorrow' },
  })
  assert.throws(() => reviewAction({ ...form, tool: 'missing' }, [tool], extensions), /Choose a tool/)
  for (const value of ['true', '[]', 'null', '{invalid}', JSON.stringify({ content: 'a'.repeat(33000) })])
    assert.throws(() => toolArgs(value))
})

test('Apple reminder editor keeps undated, date-only and timed reminders distinct through review and edits', () => {
  const reminders: Connector = {
    id: 'reminders',
    kind: 'apple',
    name: 'Apple Reminders',
    apple: 'reminders',
    appleStatus: 'connected',
    appleDestination: 'Local · Work',
    sources: ['reminder'],
    actions: ['create_reminder'],
    createdAt: account.createdAt,
  }
  const draft = initialDraft({ type: 'create_reminder', connector: reminders.id }, zone)
  assert.ok(draft.type === 'create_reminder')
  assert.equal(draft.schedule, 'none')
  assert.throws(() => reviewAction(draft, [reminders], extensions), /reminder title/)
  draft.title = '  Buy paper  '
  draft.notes = 'Scan the receipt.'
  const undated = reviewAction(draft, [reminders], extensions)
  assert.deepEqual(undated, {
    type: 'create_reminder',
    connectorId: reminders.id,
    title: 'Buy paper',
    notes: draft.notes,
    due: undefined,
    timeZone: zone,
  })
  assert.throws(
    () => reviewAction(draft, [{ ...reminders, appleDestination: undefined }], extensions),
    /Enable creation/,
  )
  assert.throws(
    () => reviewAction(draft, [{ ...reminders, appleStatus: 'offline' }], extensions),
    /Enable creation/,
  )
  assert.throws(() => reviewAction({ ...draft, schedule: 'day' }, [reminders], extensions), /due date/)
  for (const due of ['2031-08-03', '2026-04-05T02:15:00+10:00', '2026-04-05T02:15:00+11:00']) {
    assert.ok(undated.type === 'create_reminder')
    const edit = initialDraft({}, 'UTC', { ...undated, due })
    assert.ok(edit.type === 'create_reminder')
    assert.equal(edit.schedule, due.includes('T') ? 'time' : 'day')
    assert.equal(edit.timeZone, zone)
    assert.deepEqual(reviewAction(edit, [reminders], extensions), { ...undated, due })
    if (edit.schedule === 'time')
      assert.throws(() => reviewAction({ ...edit, dueOffset: undefined }, [reminders], extensions), /twice/)
  }
  assert.throws(
    () => reviewAction({ ...draft, schedule: 'time', due: '2026-10-04T02:15' }, [reminders], extensions),
    /doesn’t exist/,
  )
})

test('switching a reviewed Google event to Apple requires explicitly removing guests first', () => {
  const calendar: Connector = {
    id: 'calendar',
    kind: 'apple',
    name: 'Apple Calendar',
    apple: 'calendar',
    appleStatus: 'connected',
    appleDestination: 'Local · Work',
    sources: ['event'],
    actions: ['create_event'],
    createdAt: account.createdAt,
  }
  const draft = initialDraft({}, zone, {
    type: 'create_event',
    connectorId: account.id,
    title: 'Meeting',
    attendees: ['name@example.com'],
    start: '2031-08-03',
    end: '2031-08-04',
    timeZone: zone,
  })
  assert.ok(draft.type === 'create_event')
  draft.connectorId = calendar.id
  assert.throws(() => reviewAction(draft, [account, calendar], extensions), /Remove guests/)
  const event = reviewAction({ ...draft, attendees: '' }, [account, calendar], extensions)
  assert.ok(event.type === 'create_event')
  assert.equal(event.connectorId, calendar.id)
  assert.equal(event.attendees, undefined)
  assert.equal(event.end, '2031-08-04')
})
