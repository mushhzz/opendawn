import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canDraft, reminderDraft } from '../src/plugins/invoiceData.ts'
import { confirmInvoice, quickBooksInvoices, type QuickBooksOptions } from '../src/plugins/quickBooks.ts'
import { docusignReport, agreementFollowUp } from '../src/plugins/docusignReport.ts'
import { readReport } from '../src/plugins/reportCsv.ts'
import { invoiceMoney, invoiceState, csvByteLimit } from '../shared/invoices.ts'
import { reviewSchema } from '../server/reviews.ts'
import { docusignFile, exportReport, envelopeId, quickBooksFile } from './report-fixtures.ts'

const zone = 'Australia/Melbourne'
const options: QuickBooksOptions = { currency: 'USD', order: 'mdy' }
const today = Date.parse('2022-05-02T15:00:00Z')
const owner = 'owner@example.org'
const books = (text: string, override?: Partial<QuickBooksOptions>) =>
  quickBooksInvoices(text, { ...options, ...override }, zone, today)
const header = 'Transaction Type,Num,Customer,Due Date,Open Balance,Currency,Email,Status,AutoPay'
const line = 'Invoice,Q100,Bluebell,05/03/2022,142.71,USD,billing@example.org,Open,No'
const one = (value = line) => books(header + '\n' + value)
const doc = (values: Parameters<typeof exportReport>[number]) => docusignReport(exportReport(values), owner)
test('QuickBooks reads customer groups, skips totals and credits, uses only Open Balance and requires one manual confirmation per draft', () => {
  const batch = books('\ufeff' + quickBooksFile)
  assert.deepEqual(batch.issues, [])
  assert.equal(batch.source, 'quickbooks')
  assert.equal(batch.items.length, 3)
  assert.equal(batch.ignored, 2)
  const [a, b, c] = batch.items
  assert.equal(a.customer, 'Bluebell, Inc.')
  assert.equal(b.customer, a.customer)
  assert.equal(c.customer, 'Fern Workshop')
  assert.equal(a.recipientIssue, 'Missing email')
  assert.equal(a.due, '2022-04-29')
  assert.equal(invoiceMoney(b), 'USD 3,247.50')
  assert.equal(invoiceState(c, '2022-04-01'), 'Automatic')
  assert.equal(batch.items.some(canDraft), false)
  assert.doesNotMatch(JSON.stringify(batch), /private invoice|other@example|paid@example|3,582/)
  assert.throws(() => confirmInvoice(a, 'test@example.org', false))
  assert.throws(() => confirmInvoice(b, 'other@example.org', true))
  assert.throws(() => confirmInvoice(c, 'auto@example.org', true))
  assert.throws(() => reminderDraft(b, batch))
  const checked = confirmInvoice(a, 'billing@example.org', true)
  assert.ok(canDraft(checked))
  assert.ok(!canDraft(a) && !canDraft(b))
  const draft = reminderDraft(checked, batch)
  assert.deepEqual(reviewSchema.parse(draft), draft)
  assert.deepEqual(draft.to, ['billing@example.org'])
  assert.match(draft.body, /USD 358\.25.*29 April 2022/)
  assert.doesNotMatch(draft.body, /Bluebell|auto@|owner@|private/)
  assert.equal(confirmInvoice(b, 'owner@example.com', true).recipient, 'owner@example.com')
})
test('QuickBooks interprets dates only as selected and rejects insufficient, conflicting and mixed-currency data', () => {
  const text = header + '\n' + line
  assert.equal(books(text).items[0].due, '2022-05-03')
  assert.equal(books(text, { order: 'dmy' }).items[0].due, '2022-03-05')
  assert.equal(books(text, { order: 'iso' }).invalid, 1)
  assert.equal(one(line.replace('05/03/2022', '2022-05-03')).items[0].due, '2022-05-03')
  assert.equal(one(line.replace('05/03/2022', '')).items[0].due, undefined)
  assert.equal(one(line.replace('142.71', '"$1,523.80"')).items[0].minor, 152380)
  assert.throws(() => books(text, { currency: 'AUD' }), /one currency/)
  assert.throws(() => books(text, { currency: 'XYZ' }), /currency/)
  assert.throws(() => books(text.replace('Open Balance', 'Amount')), /open balance/)
  assert.throws(() => books(text.replace('Open Balance', 'Open Balance,Balance Due')), /only one/)
  for (const [before, after] of [
    ['Open', 'Unknown'],
    ['No', 'Maybe'],
    ['05/03/2022', '02/29/2022'],
    ['142.71', '-0.03'],
    ['142.71', '1.345'],
    ['142.71', '"12,00"'],
    ['142.71', '€20.00'],
    ['Q100', '=FORMULA()'],
  ]) {
    const batch = one(line.replace(before, after))
    assert.equal(batch.invalid, 1, after)
    assert.equal(batch.items.length, 0, after)
  }
  assert.equal(one(line.replace('Open', 'Paid')).ignored, 1)
  assert.equal(one(line.replace('142.71', '0')).ignored, 1)
  assert.equal(one(line + '\n' + line.replace('Q100', 'q100')).invalid, 2)
  const bad = one(line.replace('billing@example.org', 'billing@@example.org')).items[0]
  assert.throws(() => confirmInvoice(bad, 'valid@example.org', true))
  const noCustomer = one(line.replace('Bluebell', '')).items[0]
  assert.throws(() => confirmInvoice(noCustomer, 'billing@example.org', true))
})

test('Docusign groups parallel signers by envelope and keeps upcoming, completed and non-signer roles out of drafts', () => {
  const report = docusignReport(docusignFile, owner)
  assert.deepEqual(report.issues, [])
  assert.equal(report.ignored, 1)
  assert.equal(report.items.length, 2)
  const [envelope, unknown] = report.items
  assert.equal(envelope.id, envelopeId)
  assert.equal(envelope.order, 1)
  assert.equal(envelope.sent, '07/09/2025 11:12 AM')
  assert.deepEqual(
    envelope.recipients.map((p) => [p.name, p.email, p.stage]),
    [
      ['Jamie', 'jamie@example.org', 'Viewed'],
      ['Morgan', 'morgan@example.org', 'Sent'],
    ],
  )
  assert.equal(unknown.recipients[0].signer, false)
  assert.throws(() => agreementFollowUp(unknown, unknown.recipients[0]))
  assert.throws(() => agreementFollowUp(unknown, envelope.recipients[0]))
  const draft = agreementFollowUp(envelope, envelope.recipients[0])
  assert.deepEqual(reviewSchema.parse(draft), draft)
  assert.deepEqual(draft.to, ['jamie@example.org'])
  assert.match(draft.subject, /01ef2090/)
  assert.doesNotMatch(JSON.stringify(draft), /owner@|morgan@|Example supplier|private|a1900a1d|https?:/)
  assert.doesNotMatch(
    JSON.stringify(report),
    /Riley|private agreement|private number|private address|later@|done@|Complete agreement/,
  )
  for (const role of ['CarbonCopy', 'InPersonSigner', 'Editor', 'Certified Delivery', 'Agent'])
    assert.deepEqual(doc({ 'Recipient Type': role }).items, [])
  for (const status of ['Completed', 'Declined', 'Voided', 'Expired', 'Deleted', 'Draft'])
    assert.deepEqual(doc({ Status: status }).items, [])
  for (const action of ['Created', 'Completed', 'Signed', 'AutoResponded', 'Declined', 'Not an action'])
    assert.deepEqual(doc({ Action: action }).items, [])
})
test('the standard Docusign report remains reviewable without exposing addresses or proposing an unverified follow-up', () => {
  const defaultReport =
    'Envelope ID,Subject,Status,Sender Name,Recipient Name,Routing Order,Action,Sent On,Completed On,Completion Time (DD:HH:MM)\n' +
    envelopeId +
    ',Studio lease,Sent,Alex,Jamie,1,Delivered,07/09/2025 11:12 AM,,'
  const reported = docusignReport(defaultReport)
  assert.equal(reported.items[0].title, 'Studio lease')
  assert.ok(!reported.items[0].recipients[0].signer)
  for (const snapshot of [
    docusignReport(docusignFile),
    reported,
    doc({ 'Delivery Method': 'SMS' }),
    doc({ 'Recipient Email': 'bad' }),
    doc({ 'Sender Email': 'wrong@example.org' }),
    doc({ 'Sender Account ID': '' }),
    doc({ 'Recipient Email': owner }),
    doc({ 'Recipient Type': '' }),
    doc({ 'Delivery Method': '' }),
  ]) {
    const item = snapshot.items[0],
      person = item.recipients[0]
    assert.ok(person.reason)
    assert.equal(person.email, undefined)
    assert.throws(() => agreementFollowUp(item, person))
  }
  assert.throws(() => docusignReport(docusignFile, 'bad'), /sender email/)
})
test('Docusign rejects conflicting identities and ambiguous routing, including stale status rows', () => {
  for (const hidden of [
    { 'Completed On': '2020-10-10' },
    { 'Declined Date': '2020-10-10' },
    { 'Sign Date': '2020-10-10' },
    { 'Envelope Voided Reason': 'old' },
    { 'Routing Order': '0' },
    { 'Routing Order': '1e2' },
  ]) {
    const report = doc(hidden)
    assert.equal(report.invalid, 1)
    assert.equal(report.items.length, 0)
  }
  for (const conflicting of [
    {},
    { Status: 'Voided' },
    { 'Sender Email': 'other@example.org' },
    { 'Routing Order': '2', 'Recipient Email': 'next@example.org' },
    { Subject: 'other subject' },
  ]) {
    const report = docusignReport(exportReport({}, conflicting), owner)
    assert.equal(report.invalid, 1)
    assert.equal(report.items.length, 0)
  }
  assert.throws(
    () => docusignReport(exportReport({}, { 'Sender Account ID': '456' }), owner),
    /several sender accounts/,
  )
  assert.throws(() => docusignReport(exportReport({ 'Envelope ID': '' }), owner), /Envelope ID/)
  assert.throws(() => docusignReport('Envelope ID,Recipient Name\nA-1,Example'), /Recipient Report/)
})
test('report parsers bound files, column counts, row counts, title blocks and encoding before review', async () => {
  await assert.rejects(readReport(new File(['fake'], 'report.xlsx')), /csv extension/)
  await assert.rejects(readReport(new File([Uint8Array.of(0xff)], 'test.csv')), /UTF-8/)
  await assert.rejects(readReport(new File(['a'.repeat(csvByteLimit + 1)], 'test.csv')), /1 MiB/)
  assert.throws(() => books(header + '\n' + (line + '\n').repeat(501)), /500 rows/)
  assert.throws(() => books(header + ','.repeat(40) + '\n' + line), /40 columns/)
  assert.throws(() => books('Preamble\n'.repeat(11) + header + '\n' + line), /QuickBooks Open Invoices/)
  assert.throws(() => books(header + '\n"unclosed'), /quotation/)
  assert.throws(() => docusignReport('\0'), /UTF-8/)
})

test('QuickBooks never treats a lone memo or unknown column as a customer heading', () => {
  for (const content of [
    quickBooksFile.replace('"Bluebell, Inc.",,,,,,,,', ',,,,,,,private note,'),
    quickBooksFile
      .replace('Date,Transaction', 'Memo field,Transaction')
      .replace('"Bluebell, Inc.",,,,,,,,', 'private note,,,,,,,,'),
    quickBooksFile.replace('"Bluebell, Inc.",,,,,,,,', 'private note,,'),
  ]) {
    const batch = books(content)
    assert.ok(batch.invalid)
    assert.equal(batch.items[0].customer, undefined)
    assert.doesNotMatch(JSON.stringify(batch), /private note/)
    assert.throws(() => confirmInvoice(batch.items[0], 'billing@example.org', true))
  }
  const grouped = books(quickBooksFile.replace('Date,Transaction', ',Transaction'))
  assert.equal(grouped.items[0].customer, 'Bluebell, Inc.')
})
test('sequential Docusign steps must identify their own sender and status, including after a completed signer', () => {
  const prior = {
    Action: 'Completed',
    'Recipient Name': 'Avery',
    'Recipient Email': 'already@example.org',
    'Sign Date': '07/09/2025',
  }
  const current = { 'Routing Order': '2' }
  const outOfOrder = docusignReport(exportReport({}, { ...prior, ...current }), owner)
  assert.equal(outOfOrder.invalid, 1)
  assert.equal(outOfOrder.items.length, 0)
  const good = docusignReport(exportReport(prior, current), owner)
  assert.equal(good.items[0].order, 2)
  assert.deepEqual(
    good.items[0].recipients.map((r) => r.email),
    ['jamie@example.org'],
  )
  for (const value of ['Sender Account ID', 'Sender Email']) {
    const unverified = docusignReport(exportReport(prior, { ...current, [value]: '' }), owner)
    assert.equal(unverified.items[0].recipients[0].email, undefined)
    assert.match(unverified.items[0].recipients[0].reason!, /Verify Sender/)
  }
  for (const value of ['Status', 'Subject', 'Sender Name']) {
    const incomplete = docusignReport(exportReport(prior, { ...current, [value]: '' }), owner)
    assert.equal(incomplete.items.length, 0)
    assert.equal(incomplete.invalid, 1)
  }
})
