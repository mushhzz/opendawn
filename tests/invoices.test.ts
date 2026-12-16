import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  csvByteLimit,
  currencyUnit,
  decimalMinor,
  invoiceDate,
  invoiceMoney,
  invoiceState,
  stripeMinor,
} from '../shared/invoices.ts'
import {
  canDraft,
  headings,
  parseInvoices,
  readInvoiceFile,
  reminderDraft,
  sampleInvoices,
} from '../src/plugins/invoiceData.ts'
import { reviewSchema } from '../server/reviews.ts'

const zone = 'Australia/Melbourne'
const now = Date.parse('2031-08-02T15:55:00Z')
const prefix = headings.join(',') + '\r\n'
const valid = 'A-1,Workshop,office@example.org,USD,9.09,2031-08-02,unpaid'
const file = (value: string) => parseInvoices(prefix + value, zone, now)

test('sample CSV and deterministic drafts retain major units, local dates and exactly one review recipient', () => {
  const text = sampleInvoices(zone, now)
  const batch = parseInvoices(text, zone, now, 'sample')
  assert.equal(batch.items.length, 3)
  assert.equal(batch.ignored, 1)
  assert.equal(batch.invalid, 0)
  assert.equal(invoiceDate(now, zone), '2031-08-03')
  assert.equal(invoiceDate(now, 'America/Toronto'), '2031-08-02')
  const [first, second, third] = batch.items
  assert.equal(invoiceMoney(first), 'AUD 380.50')
  assert.equal(invoiceState(first, invoiceDate(now, zone)), 'Overdue')
  assert.equal(invoiceState(second, invoiceDate(now, zone)), 'Overdue')
  assert.equal(invoiceState(third, invoiceDate(now, zone)), 'Upcoming')
  const draft = reminderDraft(first, batch)
  assert.deepEqual(draft, reminderDraft(first, batch))
  assert.deepEqual(reviewSchema.parse(draft), draft)
  assert.equal(draft.type, 'draft_email')
  assert.deepEqual(draft.to, ['accounts@hillside.example.org'])
  assert.equal(draft.subject, '[Sample] Payment reminder for invoice INV-1041')
  assert.match(draft.body, /AUD 380\.50\. Payment was due on 22 July 2031/)
  assert.match(reminderDraft(third, batch).body, /is due on 10 August 2031/)
  assert.ok(!JSON.stringify(draft).includes('Fern Studio'))
})

test('CSV import handles reordered columns, UTF-8 BOM, aliases, quoted commas, optional dates and closed statuses', () => {
  const batch = parseInvoices(
    '\ufeffStatus,Email,Currency,Balance Due,Invoice Number,Customer,Due Date,ignored\n' +
      'Paid,other@example.org,USD,20,INV-1,Name,2031-08-03,private\n' +
      'PARTIALLY PAID,finance+desk@example.org,JPY,4030,INV-2,"Studio, West",2031-08-03,private\n' +
      'OPEN,team@example.org,EUR,23.40,INV-3,Team,,private',
    zone,
    now,
  )
  assert.equal(batch.ignored, 1)
  assert.equal(batch.invalid, 0)
  assert.equal(batch.items.length, 2)
  assert.ok(!JSON.stringify(batch).includes('private'))
  const [today, undated] = batch.items
  assert.equal(today.customer, 'Studio, West')
  assert.equal(today.id, 'INV-2')
  assert.equal(invoiceMoney(today), 'JPY 4,030')
  assert.equal(invoiceState(today, '2031-08-03'), 'Due today')
  assert.equal(invoiceState(undated, '2031-08-03'), 'Open')
  assert.ok(!reminderDraft(undated, batch).body.includes('was due'))
  for (const status of ['paid', 'void', 'draft', 'refunded', 'cancelled', 'uncollectible', 'written off']) {
    assert.equal(file(valid.replace('unpaid', status)).ignored, 1)
  }
  assert.equal(file(valid.replace('9.09', '0')).ignored, 1)
  const automatic = parseInvoices(
    headings.join(',') + ',collection_method\n' + valid + ',charge_automatically',
    zone,
  )
  assert.equal(canDraft(automatic.items[0]), false)
})

test('invalid recipients remain visible without making mail or reflecting unsafe text', () => {
  for (const email of [
    '',
    'one@example.com;two@example.com',
    'a..b@example.org',
    '<x@example.org>',
    'address@invalid',
    'me@example.org\u202e',
    '"me@example.org\r\nBcc: other@example.com"',
    '"a@example.org,b@example.org"',
  ]) {
    const batch = file(valid.replace('office@example.org', email))
    const row = batch.items[0]
    assert.equal(row.recipient, undefined)
    assert.ok(row.recipientIssue)
    assert.equal(canDraft(row), false)
    assert.throws(() => reminderDraft(row, batch), /recipient/)
  }
  const batch = file(valid)
  assert.throws(() => reminderDraft({ ...batch.items[0], automatic: true }, batch))
  assert.throws(() => reminderDraft({ ...batch.items[0], id: 'INV\nBcc: secret@example.com' }, batch))
})

test('duplicate and malformed rows cannot turn into duplicate or invented balances', () => {
  const duplicate = file(valid + '\r\n' + valid.replace('A-1', 'a-1').replace('unpaid', 'paid'))
  assert.equal(duplicate.invalid, 2)
  assert.equal(duplicate.items.length, 0)
  for (const bad of [
    valid.replace('A-1', '=HYPERLINK(1)'),
    valid.replace('A-1', 'A\u2066-1'),
    valid.replace('9.09', '-1.00'),
    valid.replace('9.09', '1e5'),
    valid.replace('9.09', '1.005'),
    valid.replace('USD', 'XYZ'),
    valid.replace('2031-08-02', '2031-02-29'),
    valid.replace('2031-08-02', '03/04/26'),
    valid.replace('unpaid', 'UNKNOWN'),
    valid + ',extra',
  ]) {
    const report = file(bad)
    assert.equal(report.items.length, 0, bad)
    assert.equal(report.invalid, 1)
    assert.ok(!JSON.stringify(report.issues).includes('office@example.org'))
  }
})

test('CSV reads reject missing and ambiguous headers, bad encoding, excessive rows, bytes and invalid quotes', async () => {
  const text = prefix + valid
  assert.throws(() => parseInvoices(text.replace('status', 'state'), zone), /status/)
  assert.throws(() => parseInvoices(text.replace('status', 'status,invoice_status'), zone), /one status/)
  assert.throws(() => parseInvoices(text.replace('Workshop', '"Broken'), zone), /quotes/)
  const rows = Array.from({ length: 501 }, (_, i) => valid.replace('A-1', 'ID-' + i))
  assert.equal(file(rows.slice(0, 500).join('\r\n')).items.length, 500)
  assert.throws(() => file(rows.join('\r\n')), /500/)
  assert.throws(() => file('é'.repeat(csvByteLimit)), /MiB/)
  await assert.rejects(readInvoiceFile(new File([new Uint8Array([0xff, 0xfe])], 'invoices.csv'), zone), /UTF-8/)
  await assert.rejects(readInvoiceFile(new File([text], 'invoices.csv.exe'), zone), /extension/)
  await assert.rejects(readInvoiceFile(new File([new Uint8Array(csvByteLimit + 1)], 'large.csv'), zone), /MiB/)
  assert.equal((await readInvoiceFile(new File([text], 'Invoices.CSV'), zone)).items[0].id, 'A-1')
})

test('CSV and Stripe preserve exact balances for zero, two and three decimal currencies', () => {
  for (const [currency, input, expected] of [
    ['JPY', 12345, 'JPY 12,345'],
    ['AUD', 12005, 'AUD 120.05'],
    ['USD', 29, 'USD 0.29'],
    ['ISK', 900, 'ISK 9'],
    ['UGX', 310000, 'UGX 3,100'],
    ['HUF', 1001, 'HUF 10.01'],
    ['TWD', 1500, 'TWD 15.00'],
    ['MGA', 1234, 'MGA 1,234'],
  ] as const) {
    const unit = currencyUnit(currency.toLowerCase(), true)!
    assert.equal(invoiceMoney({ ...unit, minor: stripeMinor(input, currency)! }), expected)
  }
  assert.equal(stripeMinor(101, 'ISK'), undefined)
  assert.equal(stripeMinor(101, 'UGX'), undefined)
  assert.equal(stripeMinor(Number.MAX_SAFE_INTEGER, 'USD'), undefined)
  assert.equal(stripeMinor(0.5, 'USD'), undefined)
  assert.equal(decimalMinor('100.00', 0), 100)
  assert.equal(decimalMinor('100.10', 0), undefined)
  assert.equal(decimalMinor('0.29', 2), 29)
  assert.equal(decimalMinor('0.01', 2), 1)
  assert.equal(decimalMinor('0.001', 3), 1)
  assert.equal(invoiceMoney(file(valid.replace('USD,9.09', 'KWD,1.005')).items[0]), 'KWD 1.005')
})
