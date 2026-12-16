import { Temporal } from '@js-temporal/polyfill'

/** Ephemeral invoice snapshots. There is no account credential or payment link in this contract. */
export type StripeMode = 'disabled' | 'missing' | 'invalid' | 'test' | 'live'
export interface InvoiceAccess {
  stripe: StripeMode
}
export interface Invoice {
  id: string
  number?: string
  customer?: string
  recipient?: string
  recipientIssue?: 'Invalid email' | 'Missing email'
  currency: string
  /** An exact integer. Units, including zero-decimal currencies, are explicit. */
  minor: number
  digits: number
  due?: string
  automatic: boolean
  /** Exported balances require a manual payment and address check before drafting. */
  reviewRequired?: boolean
}
export interface InvoiceBatch {
  source: 'csv' | 'sample' | 'stripe' | 'quickbooks'
  mode?: 'test' | 'live'
  loadedAt: number
  timeZone: string
  items: Invoice[]
  ignored: number
  invalid: number
  issues: { row: number; message: string }[]
  truncated: boolean
}

export type InvoiceState = 'Automatic' | 'Overdue' | 'Due today' | 'Upcoming' | 'Open'
export const csvByteLimit = 1_048_576
export const csvRowLimit = 500
export const stripeRowLimit = 200
export const draftLimit = 20
const supported = new Set(Intl.supportedValuesOf('currency'))
const units = new Map<string, number>()
const zeroStripe = new Set('BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF UGX VND VUV XAF XOF XPF ISK'.split(' '))
const tooLarge = 9_000_000_000_000

export function invoiceDate(ms: number, zone: string): string {
  return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone).toPlainDate().toString()
}
export function invoiceState(item: Invoice, today: string): InvoiceState {
  if (item.automatic) return 'Automatic'
  if (!item.due) return 'Open'
  return item.due < today ? 'Overdue' : item.due === today ? 'Due today' : 'Upcoming'
}

export function currencyUnit(code: string, stripe = false) {
  const currency = code.trim().toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency) || !supported.has(currency)) return
  let digits = units.get(currency)
  if (digits === undefined) {
    digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits
    if (digits === undefined || digits > 3) return
    // Locale data can prefer whole forints. Stripe invoices still carry hundredths.
    if (currency === 'HUF') digits = 2
    units.set(currency, digits)
  }
  if (stripe) digits = zeroStripe.has(currency) ? 0 : Math.max(2, digits)
  return { currency, digits }
}

/** CSV amounts are major units. No floating-point rounding, currency symbols or locale guessing. */
export function decimalMinor(input: string, digits: number): number | undefined {
  const value = input.trim()
  if (!/^\d{1,15}(?:\.\d{1,8})?$/.test(value) || !Number.isInteger(digits) || digits < 0 || digits > 3) return
  const [whole, fraction = ''] = value.split('.')
  if (/[1-9]/.test(fraction.slice(digits))) return
  const amount = Number(whole + fraction.slice(0, digits).padEnd(digits, '0'))
  return amount <= tooLarge ? amount : undefined
}

/** ISK and UGX are represented in hundredths by Stripe, even though fractions are not permitted. */
export function stripeMinor(raw: unknown, currency: string): number | undefined {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) return
  const amount = currency === 'ISK' || currency === 'UGX' ? raw / 100 : raw
  if (Number.isSafeInteger(amount) && amount <= tooLarge) return amount
}

const printers = new Map<string, Intl.NumberFormat>()
export function invoiceMoney(item: Pick<Invoice, 'minor' | 'digits' | 'currency'>) {
  const key = item.currency + item.digits
  let printer = printers.get(key)
  if (!printer) {
    printer = new Intl.NumberFormat('en', {
      style: 'currency',
      currency: item.currency,
      currencyDisplay: 'code',
      minimumFractionDigits: item.digits,
      maximumFractionDigits: item.digits,
    })
    printers.set(key, printer)
  }
  return printer.format(item.minor / 10 ** item.digits).replace(/[\u00a0\u202f]/g, ' ')
}

/** Identifiers enter an email subject, unlike the optional customer name which stays in the table. */
export function invoiceReference(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(raw)) return
  const value = raw.trim()
  if (value.length > 96 || !/^#?[\p{L}\p{N}][\p{L}\p{N} ._()#/-]*$/u.test(value) || value.includes('//')) return
  return value
}
export function invoiceCustomer(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(raw)) return
  const value = raw.trim()
  return value && value.length <= 180 ? value : undefined
}
export function recipientFields(raw: unknown): Pick<Invoice, 'recipient' | 'recipientIssue'> {
  if (raw == null || raw === '') return { recipientIssue: 'Missing email' }
  if (typeof raw === 'string' && !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(raw)) {
    const recipient = raw.trim()
    const [name, domain, extra] = recipient.split('@')
    if (
      recipient.length <= 254 &&
      name &&
      name.length <= 64 &&
      !name.startsWith('.') &&
      !name.endsWith('.') &&
      !name.includes('..') &&
      /^[A-Za-z0-9_+'%.-]+$/.test(name) &&
      extra === undefined &&
      domain &&
      /\.[a-z]{2,63}$/i.test(domain) &&
      domain.split('.').every((part) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(part))
    )
      return { recipient }
  }
  return { recipientIssue: 'Invalid email' }
}

export function invoiceBatch(source: InvoiceBatch['source'], timeZone: string, now = Date.now()): InvoiceBatch {
  return { source, timeZone, loadedAt: now, items: [], ignored: 0, invalid: 0, issues: [], truncated: false }
}
export function invoiceIssue(batch: InvoiceBatch, row: number, message: string) {
  batch.invalid++
  if (batch.issues.length < 10) batch.issues.push({ row, message })
}
