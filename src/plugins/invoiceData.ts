import Papa from 'papaparse'
import { readReport } from './reportCsv.ts'
import { Temporal } from '@js-temporal/polyfill'
import type { ReviewAction } from '../../shared/app.ts'
import {
  csvByteLimit,
  csvRowLimit,
  currencyUnit,
  decimalMinor,
  invoiceBatch,
  invoiceCustomer,
  invoiceDate,
  invoiceIssue,
  invoiceMoney,
  invoiceReference,
  invoiceState,
  recipientFields,
  type Invoice,
  type InvoiceBatch,
} from '../../shared/invoices.ts'

export type ReminderEmail = Extract<ReviewAction, { type: 'draft_email' }>
export const headings = [
  'invoice_id',
  'customer_name',
  'customer_email',
  'currency',
  'amount_remaining',
  'due_date',
  'status',
]
const aliases = {
  id: ['invoice_id', 'id', 'invoice'],
  number: ['invoice_number', 'number', 'invoice_no'],
  name: ['customer_name', 'customer', 'name'],
  email: ['customer_email', 'email', 'billing_email'],
  amount: ['amount_remaining', 'balance_due', 'outstanding_balance', 'balance_remaining'],
  currency: ['currency', 'currency_code'],
  due: ['due_date', 'due', 'payment_due_date'],
  status: ['status', 'invoice_status'],
  collection: ['collection_method'],
}
const open = new Set(['open', 'unpaid', 'past_due', 'overdue', 'partially_paid', 'partial'])
const closed = new Set([
  'draft',
  'paid',
  'void',
  'voided',
  'canceled',
  'cancelled',
  'refunded',
  'uncollectible',
  'written_off',
  'closed',
])
const simplify = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
const todayLabel = new Intl.DateTimeFormat('en-GB', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
const longLabel = new Intl.DateTimeFormat('en-GB', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
})
export const dueLabel = (day: string, long = false) =>
  (long ? longLabel : todayLabel).format(new Date(day + 'T12:00:00Z'))

function headingsFor(values: string[]) {
  const names = values.map(simplify)
  const index = {} as Record<keyof typeof aliases, number>
  for (const key of Object.keys(aliases) as (keyof typeof aliases)[]) {
    const matches = names.flatMap((value, i) => (aliases[key].includes(value) ? [i] : []))
    if (matches.length > 1) throw new Error('Use only one ' + aliases[key][0] + ' column.')
    index[key] = matches[0] ?? -1
  }
  if (index.id < 0) index.id = index.number
  const required = (['id', 'email', 'amount', 'currency', 'due', 'status'] as const).filter(
    (key) => index[key] < 0,
  )
  if (required.length)
    throw new Error(
      'Add the missing ' +
        required.map((key) => aliases[key][0]).join(', ') +
        (required.length === 1 ? ' column.' : ' columns.'),
    )
  return index
}

export function sampleInvoices(timeZone: string, now = Date.now()) {
  const today = Temporal.PlainDate.from(invoiceDate(now, timeZone))
  const day = (days: number) => today.add({ days }).toString()
  return Papa.unparse(
    [
      headings,
      ['INV-1041', 'Hillside Books', 'accounts@hillside.example.org', 'AUD', '380.50', day(-12), 'open'],
      ['INV-1044', 'Fern Studio', 'office@fern.example.org', 'AUD', '125.00', day(-3), 'partially_paid'],
      ['INV-1048', 'Harbor Print', 'invoices@harbor.example.org', 'USD', '210.00', day(7), 'open'],
      ['INV-1039', 'Maple Workshop', 'hello@maple.example.org', 'AUD', '0.00', day(-15), 'paid'],
    ],
    { newline: '\r\n' },
  )
}

/** Browser-only CSV decoding. Unknown columns, raw records and rejected values aren't kept in the snapshot. */
export function parseInvoices(text: string, timeZone: string, now = Date.now(), source: 'csv' | 'sample' = 'csv') {
  if (new TextEncoder().encode(text).length > csvByteLimit) throw new Error('Choose a CSV up to 1 MiB.')
  if (!text.trim() || text.includes('\0'))
    throw new Error('Choose a UTF-8 CSV with a header row and at least one invoice.')
  const result = Papa.parse<string[]>(text, {
    header: false,
    delimiter: ',',
    preview: csvRowLimit + 2,
    skipEmptyLines: 'greedy',
  })
  if (result.errors.length)
    throw new Error('Check the CSV quotes and commas. Download the sample for the expected format.')
  const [header, ...rows] = result.data
  if (!header || !rows.length) throw new Error('Add at least one invoice below the header row.')
  if (header.length > 40) throw new Error('Use 40 columns or fewer.')
  if (rows.length > csvRowLimit || result.meta.truncated) throw new Error('Choose a CSV with up to 500 invoices.')
  const index = headingsFor(header)
  const batch = invoiceBatch(source, timeZone, now)
  const ids = rows.map((row) => invoiceReference(row[index.id]))
  const keys = ids.map((id) => id?.normalize('NFKC').toLowerCase())
  const seen = new Set<string>(),
    duplicates = new Set<string>()
  for (const key of keys) {
    if (!key) continue
    if (seen.has(key)) duplicates.add(key)
    seen.add(key)
  }
  for (const [i, row] of rows.entries()) {
    const skip = (message: string) => invoiceIssue(batch, i + 2, message)
    const id = ids[i]
    if (row.length !== header.length) skip('Different number of columns from the header.')
    else if (!id) skip('Use a short invoice ID without links or control characters.')
    else if (duplicates.has(keys[i]!)) skip('Duplicate invoice ID. Keep one row per invoice.')
    else {
      const status = simplify(row[index.status])
      if (closed.has(status)) {
        batch.ignored++
        continue
      }
      if (!open.has(status)) {
        skip('Unknown status. Check whether the invoice is unpaid.')
        continue
      }
      const method = simplify(row[index.collection] || '')
      const automatic = method === 'charge_automatically' || method === 'automatic'
      if (method && !automatic && method !== 'send_invoice' && method !== 'manual') {
        skip('Unknown collection method.')
        continue
      }
      const unit = currencyUnit(row[index.currency])
      if (!unit) {
        skip('Use a supported three-letter currency code.')
        continue
      }
      const minor = decimalMinor(row[index.amount], unit.digits)
      if (minor === undefined) {
        skip('Use a positive decimal balance in the currency’s major units.')
        continue
      }
      if (minor === 0) {
        batch.ignored++
        continue
      }
      const due = row[index.due].trim()
      if (due) {
        try {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Temporal.PlainDate.from(due).year < 1) throw new Error()
        } catch {
          skip('Use a real due date in YYYY-MM-DD format, or leave it blank.')
          continue
        }
      }
      batch.items.push({
        id,
        number: index.number !== index.id ? invoiceReference(row[index.number]) : undefined,
        customer: invoiceCustomer(row[index.name]),
        ...recipientFields(row[index.email]),
        ...unit,
        minor,
        due: due || undefined,
        automatic,
      })
    }
  }
  return batch
}

export async function readInvoiceFile(file: File, timeZone: string) {
  return parseInvoices(await readReport(file), timeZone)
}

export function canDraft(item: Invoice) {
  return (
    !item.automatic &&
    !item.reviewRequired &&
    !item.recipientIssue &&
    !!item.recipient &&
    recipientFields(item.recipient).recipient === item.recipient &&
    !!invoiceReference(item.number ?? item.id) &&
    Number.isSafeInteger(item.minor) &&
    item.minor > 0
  )
}

export function reminderDraft(item: Invoice, batch: InvoiceBatch): ReminderEmail {
  if (!canDraft(item)) throw new Error('Choose an invoice with a positive balance and a valid recipient.')
  const reference = item.number || item.id
  const today = invoiceDate(batch.loadedAt, batch.timeZone)
  const state = invoiceState(item, today)
  const deadline = item.due
    ? ' Payment ' + (state === 'Overdue' ? 'was' : 'is') + ' due on ' + dueLabel(item.due, true) + '.'
    : ''
  const prefix = batch.mode === 'test' ? '[Test] ' : batch.source === 'sample' ? '[Sample] ' : ''
  const request =
    state === 'Overdue'
      ? 'Otherwise, could you let me know when to expect payment?'
      : 'Please let me know if you need another copy of the invoice.'
  return {
    type: 'draft_email',
    to: [item.recipient!],
    subject: prefix + 'Payment reminder for invoice ' + reference,
    body: [
      'Hello,',
      'I’m following up on invoice ' +
        reference +
        '. Our records show a remaining balance of ' +
        invoiceMoney(item) +
        '.' +
        deadline,
      'If you’ve already paid, please disregard this note. ' + request,
      'Thank you.',
    ].join('\n\n'),
  }
}
