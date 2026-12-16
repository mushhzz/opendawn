import { Temporal } from '@js-temporal/polyfill'
import {
  currencyUnit,
  decimalMinor,
  invoiceBatch,
  invoiceCustomer,
  invoiceIssue,
  invoiceReference,
  recipientFields,
  type Invoice,
} from '../../shared/invoices.ts'
import { reportKey, reportRows } from './reportCsv.ts'

export type DateOrder = 'mdy' | 'dmy' | 'iso'
export type QuickBooksOptions = { currency: string; order: DateOrder }
const columns = {
  date: ['date', 'transaction date'],
  type: ['transaction type', 'type'],
  id: ['num', 'no', '#', 'invoice no', 'invoice number'],
  due: ['due date'],
  balance: ['open balance', 'balance due'],
  email: ['email', 'customer email', 'billing email', 'email address', 'customer email address'],
  customer: ['name', 'customer', 'customer name', 'customer full name'],
  currency: ['currency', 'currency code'],
  method: ['collection method', 'automatic payment', 'autopay', 'auto pay'],
  status: ['status', 'invoice status', 'payment status'],
}
const nonInvoice = new Set([
  'credit memo',
  'credit note',
  'payment',
  'deposit',
  'journal entry',
  'journal',
  'sales receipt',
  'refund receipt',
  'credit',
  'discount',
])
const closed = new Set([
  'paid',
  'paid in full',
  'closed',
  'void',
  'voided',
  'canceled',
  'cancelled',
  'draft',
  'written off',
  'refunded',
  'uncollectible',
])
const active = new Set(['open', 'overdue', 'past due', 'partial', 'partially paid', 'unpaid', 'due', 'not paid'])
const manual = new Set(['send invoice', 'manual', 'no', 'false', 'off'])
const automatic = new Set(['charge automatically', 'automatic', 'autopay', 'auto pay', 'yes', 'true', 'on'])
function dueDate(raw: string, order: DateOrder) {
  const input = raw.trim()
  if (!input) return
  let value = input
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(input)
  if (parts && order !== 'iso') {
    const [, a, b, year] = parts
    const [month, day] = order === 'mdy' ? [a, b] : [b, a]
    value = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0')
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Temporal.PlainDate.from(value).year < 1) throw new Error()
  return value
}

function openBalance(raw: string, currency: string, digits: number) {
  let amount = raw.trim()
  const symbol = /^([A-Z]{3}|[A-Z]{0,2}\$|[£€¥])\s*/.exec(amount)
  if (symbol) {
    const symbols: Record<string, string[]> = {
      $: ['USD', 'AUD', 'NZD', 'CAD', 'SGD', 'HKD', 'MXN'],
      A$: ['AUD'],
      AU$: ['AUD'],
      US$: ['USD'],
      CA$: ['CAD'],
      C$: ['CAD'],
      NZ$: ['NZD'],
      '£': ['GBP'],
      '€': ['EUR'],
      '¥': ['JPY', 'CNY'],
    }
    if (!(symbols[symbol[1]] ?? [symbol[1]]).includes(currency)) return
    amount = amount.slice(symbol[0].length)
  }
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(amount)) return
  return decimalMinor(amount.replaceAll(',', ''), digits)
}

/** One report, one explicitly confirmed currency. Never infer contact details across groups. */
export function quickBooksInvoices(text: string, settings: QuickBooksOptions, zone: string, now = Date.now()) {
  const unit = currencyUnit(settings.currency)
  if (!unit) throw new Error('Enter the three-letter currency for this single-currency report.')
  if (!['mdy', 'dmy', 'iso'].includes(settings.order)) throw new Error('Choose the report’s date format.')
  const { rows, header } = reportRows(text, columns, ['type', 'id', 'due', 'balance'], 'QuickBooks Open Invoices')
  const batch = invoiceBatch('quickbooks', zone, now)
  const ids = new Map<string, number>()
  for (const row of rows) {
    if (reportKey(row.get('type')) !== 'invoice') continue
    const id = invoiceReference(row.get('id'))?.normalize('NFKC').toLowerCase()
    if (id) ids.set(id, (ids.get(id) ?? 0) + 1)
  }
  let group: string | undefined
  for (const row of rows) {
    const skip = (message: string) => invoiceIssue(batch, row.row, message)
    const get = row.get
    const type = reportKey(get('type'))
    const first = row.values.find((v) => v.trim())?.trim() ?? ''
    if (!type && !get('id').trim() && !get('due').trim()) {
      if (/^total(?:\s|$)|^(?:grand total|accrual basis|cash basis)\b/i.test(first)) {
        group = undefined
        continue
      }
      // In grouped exports the customer heading occupies a single cell, often in the Date column.
      const heading = get('customer').trim() || get('date').trim() || (!header[0] && row.values[0]?.trim())
      if (heading && (row.valid || row.values.length === 1) && row.values.filter((v) => v.trim()).length === 1) {
        group = invoiceCustomer(heading)
        continue
      }
    }
    if (!row.valid) {
      group = undefined
      skip('The column count differs from the header.')
      continue
    }
    if (nonInvoice.has(type)) {
      batch.ignored++
      continue
    }
    if (type !== 'invoice') {
      group = undefined
      skip('Expected an Invoice transaction.')
      continue
    }
    const id = invoiceReference(get('id'))
    if (!id) {
      skip('Choose an invoice with a valid transaction number.')
      continue
    }
    if (ids.get(id.normalize('NFKC').toLowerCase()) !== 1) {
      skip('Duplicate invoice number. Check the export.')
      continue
    }
    const status = reportKey(get('status'))
    if (closed.has(status)) {
      batch.ignored++
      continue
    }
    if (status && !active.has(status)) {
      skip('Unknown invoice status.')
      continue
    }
    const method = reportKey(get('method'))
    if (method && !manual.has(method) && !automatic.has(method)) {
      skip('Unknown payment collection method.')
      continue
    }
    const currency = get('currency').trim().toUpperCase()
    if (currency && unit.currency !== currency)
      throw new Error('The selected currency differs from a report row. Export one currency at a time.')
    const minor = openBalance(get('balance'), unit.currency, unit.digits)
    if (minor === undefined) {
      skip('Check the Open Balance, currency and decimal point.')
      continue
    }
    if (minor === 0) {
      batch.ignored++
      continue
    }
    let due: string | undefined
    try {
      due = dueDate(get('due'), settings.order)
    } catch {
      skip('Check the date format and Due Date.')
      continue
    }
    const customer = get('customer').trim() ? invoiceCustomer(get('customer')) : group
    batch.items.push({
      ...unit,
      id,
      customer,
      due,
      minor,
      ...recipientFields(get('email')),
      automatic: automatic.has(method),
      reviewRequired: true,
    })
  }
  return batch
}

/** A user confirms one exact row, never the entire export. */
export function confirmInvoice(item: Invoice, address: string, confirmed: boolean): Invoice {
  const email = recipientFields(address)
  if (
    !item.reviewRequired ||
    item.automatic ||
    !item.customer ||
    !confirmed ||
    !email.recipient ||
    item.recipientIssue === 'Invalid email' ||
    (item.recipient && email.recipient !== item.recipient)
  )
    throw new Error('Check the invoice, confirm manual collection and enter one valid billing email.')
  return { ...item, recipient: email.recipient, recipientIssue: undefined, reviewRequired: false }
}
