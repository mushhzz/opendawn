import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Connectors } from '../server/connectors/index.ts'

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'opendawn-connectors-test-'))
  const data = join(root, 'data')
  mkdirSync(data, { mode: 0o700 })
  const database = new DatabaseSync(join(data, 'connectors.sqlite'))
  t.after(() => {
    database.close()
    rmSync(root, { recursive: true, force: true })
  })
  const connectors = new Connectors(database, data)
  return { root, data, database, connectors }
}

function event(lines: string[]) {
  return ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n')
}

function calendar(...events: string[]) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR', ''].join('\r\n')
}

test('inbox and optional examples are independent, persistent, refreshed from disk and searchable by content', async (t) => {
  const { connectors, database, data } = fixture(t)
  assert.deepEqual(connectors.list(), [])
  const inbox = connectors.connectInbox()
  const examples = connectors.connectInbox(true)
  assert.equal(connectors.connectFolder(inbox.path!).id, inbox.id)
  assert.equal(connectors.options().examplesPath, examples.path)
  assert.equal(inbox.builtin, 'inbox')
  assert.equal(examples.builtin, 'examples')
  assert.equal(connectors.list().length, 2)
  const path = join(inbox.path!, 'notes', 'launch.md')
  mkdirSync(join(inbox.path!, 'notes'))
  writeFileSync(path, '# Sprint notes\n\nDesigns approved. RÉSUMÉ tomorrow.')
  writeFileSync(join(examples.path!, 'demo.txt'), 'Only the examples connector can see me.')
  const first = await connectors.search('tomorrow resume')
  assert.equal(first.errors.length, 0)
  assert.equal(first.items.length, 1)
  assert.equal(first.items[0].title, 'Sprint notes')
  assert.equal(first.items[0].path, join('notes', 'launch.md'))
  assert.equal(first.items[0].body, undefined)
  assert.equal((await connectors.recent({ limit: 1 })).truncated, true)
  assert.equal((await connectors.search('demo', { connectorId: inbox.id })).items.length, 0)
  const afterRestart = new Connectors(database, data)
  const id = first.items[0].id
  assert.equal((await afterRestart.search('resume')).items[0].id, id)
  writeFileSync(path, '# Changed\n\nAn updated plan.')
  assert.equal((await afterRestart.detail(id)).body, '# Changed\n\nAn updated plan.')
  assert.equal((await afterRestart.search('resume')).items.length, 0)
  await assert.rejects(afterRestart.detail(id + 'x'), /Invalid source id/)
  afterRestart.disconnect(examples.id)
  assert.equal((await afterRestart.search('demo')).items.length, 0)
  assert.equal(existsSync(join(examples.path!, 'demo.txt')), true)
  assert.equal((await afterRestart.search('updated')).items.length, 1)
  afterRestart.disconnect(inbox.id)
  await assert.rejects(afterRestart.detail(id), /no longer available/)
  assert.equal((await afterRestart.search('updated')).items.length, 0)
})

test('only supported regular files are visible and a broken source does not mask good results', async (t) => {
  const { root, data, connectors } = fixture(t)
  const source = join(root, 'notes')
  const external = join(root, 'external')
  mkdirSync(source)
  mkdirSync(external)
  writeFileSync(join(source, 'allowed.txt'), 'OK')
  writeFileSync(join(source, '.secret.md'), 'excluded')
  writeFileSync(join(source, 'blob.txt'), Buffer.from([0, 1, 2, 3]))
  writeFileSync(join(source, 'untrusted.html'), '<h1>excluded</h1>')
  writeFileSync(join(source, 'large.txt'), Buffer.alloc(1024 * 1024 + 1, 0x41))
  writeFileSync(join(external, 'private.txt'), 'excluded')
  symlinkSync(external, join(source, 'outside'))
  symlinkSync(join(external, 'private.txt'), join(source, 'symlink.txt'))
  linkSync(join(external, 'private.txt'), join(source, 'hardlink.txt'))
  const connection = connectors.connectFolder(source)
  const found = await connectors.search('')
  assert.equal(found.truncated, true)
  assert.equal(found.errors.length, 1)
  assert.deepEqual(
    found.items.map((item) => item.title),
    ['allowed.txt'],
  )
  assert.equal((await connectors.search('excluded')).items.length, 0)
  assert.throws(() => connectors.connectFolder('/'), /outside the app/)
  assert.throws(() => connectors.connectFolder('.'), /absolute/)
  assert.throws(() => connectors.connectFolder(data), /outside the app/)
  assert.throws(() => connectors.connectFolder(join(source, 'allowed.txt')), /folder/)
  unlinkSync(join(source, 'allowed.txt'))
  symlinkSync(join(external, 'private.txt'), join(source, 'allowed.txt'))
  await assert.rejects(connectors.detail(found.items[0].id), /Linked files/)
  renameSync(source, join(root, 'old'))
  mkdirSync(source)
  writeFileSync(join(source, 'private.md'), 'excluded')
  writeFileSync(join(connectors.connectInbox().path!, 'good.txt'), 'survives')
  const partial = await connectors.search('')
  assert.equal(partial.errors[0].connectorId, connection.id)
  assert.deepEqual(
    partial.items.map((item) => item.title),
    ['good.txt'],
  )
})

test('local date windows respect Melbourne summer time, mailbox decoding and half-open boundaries', async (t) => {
  const { connectors } = fixture(t)
  const inbox = connectors.connectInbox()
  writeFileSync(
    join(inbox.path!, 'mail.eml'),
    [
      'From: Priya Patel <priya@example.com>',
      'To: User <user@example.com>',
      'Date: Wed, 16 Dec 2026 13:00:00 +0000',
      'Subject: =?UTF-8?Q?Budget_=C3=A9tat?=',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Please confirm the =E2=82=AC42 estimate.',
      '',
    ].join('\r\n'),
  )
  const day = { from: '2026-12-17', until: '2026-12-18', timeZone: 'Australia/Melbourne' }
  const result = await connectors.search('estimat', day)
  assert.equal(result.items.length, 1)
  const message = await connectors.detail(result.items[0].id)
  assert.equal(message.kind, 'mail')
  assert.equal(message.from, 'Priya Patel <priya@example.com>')
  assert.deepEqual(message.to, ['User <user@example.com>'])
  assert.equal(message.title, 'Budget état')
  assert.equal(message.date, '2026-12-16T13:00:00.000Z')
  assert.equal(message.body, 'Please confirm the €42 estimate.')
  assert.equal((await connectors.search('', { ...day, timeZone: 'UTC' })).items.length, 0)
  assert.equal((await connectors.search('', { ...day, from: '2026-12-16', until: '2026-12-17' })).items.length, 0)
  assert.throws(() => connectors.search('', { timeZone: 'Fake/Zone' }), /time zone/)
  assert.throws(() => connectors.search('', { from: '2026-02-30' }), /real date/)
  assert.throws(() => connectors.search('', { from: '2026-12-17T10:30' }), /offset/)
  assert.throws(() => connectors.search('', { ...day, until: '2026-12-16' }), /after/)
  assert.throws(() => connectors.search('', { limit: 0 }), /limit/)
  assert.throws(() => connectors.search('', { signal: AbortSignal.abort() }), /abort/i)
})

test('calendar windows include ongoing events, date-only days and floating time in the requested zone', async (t) => {
  const { connectors } = fixture(t)
  const folder = connectors.connectInbox().path!
  writeFileSync(
    join(folder, 'planning.ics'),
    calendar(
      event(['UID:a', 'SUMMARY:Ongoing', 'DTSTART:20261216T125500Z', 'DTEND:20261216T131500Z']),
      event(['UID:b', 'SUMMARY:Offsite', 'DTSTART;VALUE=DATE:20261217', 'DTEND;VALUE=DATE:20261218']),
      event([
        'UID:c',
        'SUMMARY:Lunch',
        'DTSTART:20261217T120000',
        'DTEND:20261217T130000',
        'LOCATION:Kitchen',
        'DESCRIPTION:Table for three',
        'ATTENDEE:mailto:abc@example.com',
      ]),
      event(['UID:d', 'SUMMARY:Ended', 'DTSTART:20261216T121000Z', 'DTEND:20261216T130000Z']),
      event(['UID:e', 'SUMMARY:Later', 'DTSTART:20261217T130000Z', 'DTEND:20261217T131500Z']),
      event(['UID:f', 'SUMMARY:Cancelled', 'DTSTART:20261217T010000Z', 'STATUS:CANCELLED']),
    ),
  )
  const day = { from: '2026-12-17', until: '2026-12-18', timeZone: 'Australia/Melbourne' }
  const result = await connectors.recent(day)
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.items.map((item) => item.title).sort(), ['Lunch', 'Offsite', 'Ongoing'])
  const lunch = result.items.find((item) => item.title === 'Lunch')!
  assert.equal(lunch.start, '2026-12-17T01:00:00.000Z')
  assert.equal(lunch.end, '2026-12-17T02:00:00.000Z')
  assert.equal(lunch.location, 'Kitchen')
  assert.deepEqual(lunch.attendees, ['abc@example.com'])
  const offsite = result.items.find((item) => item.title === 'Offsite')!
  assert.equal(offsite.start, day.from)
  assert.equal(offsite.end, day.until)
  assert.equal(offsite.allDay, true)
  assert.equal(offsite.date, '2026-12-16T13:00:00.000Z')
  assert.equal((await connectors.detail(lunch.id)).body, 'Table for three')
  assert.equal((await connectors.search('Kitchen three', day)).items[0].id, lunch.id)
})

test('weekly ICS preserves local time across DST and applies exceptions, exclusions and cancellations', async (t) => {
  const { connectors } = fixture(t)
  const folder = connectors.connectInbox().path!
  writeFileSync(
    join(folder, 'series.ics'),
    calendar(
      event([
        'UID:weekly',
        'SUMMARY:Standup',
        'DTSTART;TZID=Australia/Melbourne:20260928T090000',
        'DTEND;TZID=Australia/Melbourne:20260928T093000',
        'RRULE:FREQ=WEEKLY;COUNT=5',
        'EXDATE;TZID=Australia/Melbourne:20261012T090000',
      ]),
      event([
        'UID:weekly',
        'SUMMARY:Delayed',
        'RECURRENCE-ID;TZID=Australia/Melbourne:20261019T090000',
        'DTSTART;TZID=Australia/Melbourne:20261019T100000',
        'DTEND;TZID=Australia/Melbourne:20261019T103000',
      ]),
      event([
        'UID:weekly',
        'STATUS:CANCELLED',
        'RECURRENCE-ID;TZID=Australia/Melbourne:20261026T090000',
        'DTSTART;TZID=Australia/Melbourne:20261026T090000',
        'DTEND;TZID=Australia/Melbourne:20261026T093000',
      ]),
    ),
  )
  const found = await connectors.search('', { from: '2026-09-27', until: '2026-11-01', timeZone: 'UTC' })
  assert.deepEqual(found.errors, [])
  assert.deepEqual(found.items.map((item) => item.start).sort(), [
    '2026-09-27T23:00:00.000Z',
    '2026-10-04T22:00:00.000Z',
    '2026-10-18T23:00:00.000Z',
  ])
  const delayed = found.items.find((item) => item.title === 'Delayed')!
  assert.equal((await connectors.detail(delayed.id)).end, '2026-10-18T23:30:00.000Z')
  assert.equal(new Set(found.items.map((item) => item.id)).size, 3)
})

test('a file creation is signed, durable, exclusive, single-use and invalidated by disconnect', async (t) => {
  const { connectors, data, database } = fixture(t)
  const inbox = connectors.connectInbox()
  const action = { type: 'create_file' as const, filename: 'draft.md', connectorId: inbox.id, content: 'Draft α' }
  const proposal = connectors.propose(action)
  const path = join(inbox.path!, 'draft.md')
  assert.equal(existsSync(path), false)
  assert.ok(proposal.preview.includes(action.content))
  await assert.rejects(
    connectors.executeApproved({ ...proposal, action: { ...action, content: 'Substitution' } }, 'a1'),
    /changed/,
  )
  await assert.rejects(connectors.executeApproved({ ...proposal, preview: 'Wrong' }, 'a1'), /changed/)
  assert.equal(existsSync(path), false)
  await assert.rejects(connectors.executeApproved(proposal, ''), /approval id/)
  const resumed = new Connectors(database, data)
  const results = await Promise.allSettled([
    resumed.executeApproved(JSON.parse(JSON.stringify(proposal)), 'a1'),
    connectors.executeApproved(proposal, 'a2'),
  ])
  assert.deepEqual(
    results.map((value) => value.status),
    ['fulfilled', 'rejected'],
  )
  assert.equal(readFileSync(path, 'utf8'), action.content)
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o077, 0)
  await assert.rejects(connectors.executeApproved(proposal, 'unused'), /already been used/)
  const next = connectors.propose({ ...action, content: 'No overwrite' })
  await assert.rejects(connectors.executeApproved(next, 'a1'), /already been used/)
  await assert.rejects(connectors.executeApproved(next, 'a3'), /already exists/)
  assert.equal(readFileSync(path, 'utf8'), action.content)
  assert.throws(
    () => connectors.propose({ type: 'send_email', connectorId: inbox.id, to: [], subject: '', body: '' }),
    /unavailable/,
  )
  for (const filename of [
    '../message.txt',
    '.hidden.md',
    '/etc/test.txt',
    'job.sh',
    'file\\name.md',
    'bad\r\n.txt',
    'a\u202E.txt',
  ]) {
    assert.throws(() => connectors.propose({ ...action, filename }))
  }
  const dangling = connectors.propose({ ...action, filename: 'pending.md' })
  connectors.disconnect(inbox.id)
  await assert.rejects(connectors.executeApproved(dangling, 'a4'), /no longer available/)
  assert.equal(existsSync(join(inbox.path!, 'pending.md')), false)
})

function testPdf() {
  const stream = 'BT /F1 16 Tf 24 280 Td (Forecast milestones) Tj ET\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 320] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let body = '%PDF-1.4\n'
  const offsets = []
  for (const [index, object] of objects.entries()) {
    offsets.push(body.length.toString().padStart(10, '0'))
    body += index + 1 + ' 0 obj\n' + object + '\nendobj\n'
  }
  const xref = body.length
  body += 'xref\n0 6\n0000000000 65535 f \n' + offsets.map((value) => value + ' 00000 n \n').join('')
  return Buffer.from(body + 'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n' + xref + '\n%%EOF\n')
}

test('PDF and Office documents are searchable from a drop-in folder but never created from plain text', async (t) => {
  const { zipSync, strToU8 } = await import('fflate')
  const { connectors } = fixture(t)
  const folder = connectors.connectInbox()
  const files = [
    ['agenda.docx', 'word/document.xml', '<w:p><w:t>Forecast planning</w:t></w:p>'],
    ['slide.pptx', 'ppt/slides/slide1.xml', '<a:p><a:t>Forecast results</a:t></a:p>'],
    ['data.xlsx', 'xl/worksheets/sheet1.xml', '<row><c><v>Forecast</v></c><c><v>15</v></c></row>'],
  ]
  for (const [name, path, content] of files) {
    writeFileSync(join(folder.path!, name), zipSync({ [path]: strToU8(content) }))
  }
  writeFileSync(join(folder.path!, 'proposal.pdf'), testPdf())
  const result = await connectors.search('forecast')
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.items.map((item) => item.title).sort(), [
    'agenda.docx',
    'data.xlsx',
    'proposal.pdf',
    'slide.pptx',
  ])
  const pdf = result.items.find((item) => item.title === 'proposal.pdf')!
  assert.match((await connectors.detail(pdf.id)).body!, /Forecast milestones/)
  for (const filename of result.items.map((item) => item.title)) {
    assert.throws(() =>
      connectors.propose({ type: 'create_file', connectorId: folder.id, filename, content: 'Not binary data' }),
    )
  }
})

test('an unrelated open-ended recurrence never shadows detail for another event', async (t) => {
  const { connectors } = fixture(t)
  const folder = connectors.connectInbox().path!
  writeFileSync(
    join(folder, 'series.ics'),
    calendar(
      event([
        'UID:series',
        'SUMMARY:Planning',
        'DTSTART:20200101T090000Z',
        'DTEND:20200101T100000Z',
        'RRULE:FREQ=WEEKLY',
      ]),
      event(['UID:single', 'SUMMARY:One-off', 'DTSTART:20200103T090000Z', 'DTEND:20200103T100000Z']),
    ),
  )
  const found = await connectors.search('One-off', { from: '2020-01-01', until: '2020-01-05', timeZone: 'UTC' })
  assert.equal(found.items.length, 1)
  assert.equal((await connectors.detail(found.items[0].id)).title, 'One-off')
})

test('credentials and prior approvals cannot be used under another connector key', async (t) => {
  const { connectors, database, root } = fixture(t)
  const inbox = connectors.connectInbox()
  const draft = connectors.propose({
    type: 'create_file',
    connectorId: inbox.id,
    filename: 'local.txt',
    content: 'Keep local',
  })
  const original = process.env.OPENDAWN_CONNECTORS_KEY
  t.after(() => {
    if (original === undefined) delete process.env.OPENDAWN_CONNECTORS_KEY
    else process.env.OPENDAWN_CONNECTORS_KEY = original
  })
  process.env.OPENDAWN_CONNECTORS_KEY = Buffer.alloc(32, 42).toString('base64')
  const changed = new Connectors(database, join(root, 'other-key'))
  const found = await changed.search('')
  assert.match(found.errors[0].message, /unlock/)
  await assert.rejects(changed.executeApproved(draft, 'do-not-write'), /changed/)
  assert.equal(existsSync(join(inbox.path!, 'local.txt')), false)
})
