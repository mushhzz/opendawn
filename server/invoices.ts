import { Router } from 'express'
import {
  currencyUnit,
  invoiceBatch,
  invoiceCustomer,
  invoiceDate,
  invoiceIssue,
  invoiceReference,
  recipientFields,
  stripeMinor,
  stripeRowLimit,
  type InvoiceBatch,
  type StripeMode,
} from '../shared/invoices.ts'

const endpoint = 'https://api.stripe.com/v1/invoices'
const pageSize = 50
const maxPages = stripeRowLimit / pageSize
const maxBytes = 12 * 1024 * 1024
const fail = 'Stripe returned an unexpected invoice list. Nothing was imported.'

class InvoiceError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function mode(env: NodeJS.ProcessEnv): StripeMode {
  if (env.OPENDAWN_LOCAL_ONLY === '1') return 'disabled'
  const key = env.OPENDAWN_STRIPE_READ_KEY
  if (!key) return 'missing'
  const match = /^rk_(live|test)_[0-9A-Za-z]{12,240}$/.exec(key)
  return match ? (match[1] === 'live' ? 'live' : 'test') : 'invalid'
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function addInvoice(batch: InvoiceBatch, row: Record<string, unknown>, id: string, position: number) {
  if (row.object !== 'invoice' || row.livemode !== (batch.mode === 'live')) throw new InvoiceError(502, fail)
  if (row.status !== 'open' || row.amount_remaining === 0) {
    batch.ignored++
    return
  }
  const unit = typeof row.currency === 'string' ? currencyUnit(row.currency, true) : undefined
  const minor = unit && stripeMinor(row.amount_remaining, unit.currency)
  if (!unit || !minor) return invoiceIssue(batch, position, 'Unsupported currency or balance.')
  const automatic = row.collection_method === 'charge_automatically'
  if (!automatic && row.collection_method !== 'send_invoice')
    return invoiceIssue(batch, position, 'Unknown collection method.')
  let due: string | undefined
  if (row.due_date !== null) {
    if (
      typeof row.due_date !== 'number' ||
      !Number.isSafeInteger(row.due_date) ||
      row.due_date < 0 ||
      row.due_date > 253_402_214_399
    )
      return invoiceIssue(batch, position, 'Invalid due date.')
    due = invoiceDate(row.due_date * 1000, batch.timeZone)
  }
  batch.items.push({
    id,
    number: invoiceReference(row.number),
    customer: invoiceCustomer(row.customer_name),
    ...recipientFields(row.customer_email),
    ...unit,
    minor,
    due,
    automatic,
  })
}

function statusError(status: number) {
  if (status === 401 || status === 403)
    return new InvoiceError(
      403,
      'Stripe denied access. Check that the restricted key has read access to Invoices.',
    )
  if (status === 429) return new InvoiceError(429, 'Stripe is busy. Wait a moment before checking again.')
  return new InvoiceError(502, 'Stripe couldn’t list invoices. Try again later or import a CSV.')
}

async function readPage(response: Response, budget: { remaining: number }): Promise<unknown> {
  const reader = response.body?.getReader()
  try {
    if (!response.ok) throw statusError(response.status)
    if (!reader || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') || ''))
      throw new InvoiceError(502, fail)
    const large = new InvoiceError(413, 'The Stripe invoice list is too large. Import a smaller CSV instead.')
    if (Number(response.headers.get('content-length')) > budget.remaining) throw large
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let text = ''
    while (true) {
      const part = await reader.read()
      if (part.done) break
      budget.remaining -= part.value.byteLength
      if (budget.remaining < 0) throw large
      text += decoder.decode(part.value, { stream: true })
    }
    return JSON.parse(text + decoder.decode())
  } finally {
    await reader?.cancel().catch(() => {})
  }
}

/** Fixed origin, HTTPS GET only. No generic Stripe proxy, writes, redirects, retries or background refresh. */
async function listInvoices(
  fetcher: typeof fetch,
  key: string,
  access: 'live' | 'test',
  timeZone: string,
  signal: AbortSignal,
) {
  const batch = invoiceBatch('stripe', timeZone)
  batch.mode = access
  const budget = { remaining: maxBytes }
  const seen = new Set<string>()
  let cursor = ''
  for (let index = 0; index < maxPages; index++) {
    const url = new URL(endpoint)
    url.searchParams.set('status', 'open')
    url.searchParams.set('limit', String(pageSize))
    if (cursor) url.searchParams.set('starting_after', cursor)
    const response = await fetcher(url, {
      method: 'GET',
      redirect: 'error',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: 'Bearer ' + key,
        Accept: 'application/json',
        'Stripe-Version': '2026-11-18.endive',
      },
    })
    const page = await readPage(response, budget)
    if (
      !object(page) ||
      page.object !== 'list' ||
      typeof page.has_more !== 'boolean' ||
      !Array.isArray(page.data) ||
      page.data.length > pageSize ||
      (!page.data.length && page.has_more)
    )
      throw new InvoiceError(502, fail)
    for (const row of page.data) {
      if (
        !object(row) ||
        typeof row.id !== 'string' ||
        !/^in_[A-Za-z0-9_]{1,180}$/.test(row.id) ||
        seen.has(row.id)
      )
        throw new InvoiceError(502, fail)
      cursor = row.id
      seen.add(cursor)
      addInvoice(batch, row, cursor, seen.size)
    }
    batch.truncated = page.has_more
    if (!page.has_more) break
  }
  return batch
}

function workspaceZone(body: unknown): string | undefined {
  if (!object(body) || Object.keys(body).some((key) => key !== 'timeZone')) return
  const value = body.timeZone ?? 'UTC'
  if (typeof value !== 'string' || value.length > 100 || /^[+-]/.test(value)) return
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone
  } catch {
    return
  }
}

/** A browser may learn availability only. The key never crosses the local server boundary into the UI. */
export function invoiceRouter(options: { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch } = {}) {
  const router = Router()
  const env = options.env ?? process.env
  let reading = false
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })
  router.get('/', (_req, res) => {
    res.json({ stripe: mode(env) })
  })
  router.post('/stripe', async (req, res) => {
    const timeZone = workspaceZone(req.body)
    if (!timeZone || Object.keys(req.query).length || !req.is('application/json') || req.get('x-opendawn') !== '1') {
      res.status(400).json({ error: 'Use the invoice plugin to check Stripe.' })
      return
    }
    const access = mode(env)
    if (access !== 'live' && access !== 'test') {
      res.status(403).json({
        error:
          access === 'disabled'
            ? 'Stripe is unavailable in local-only mode.'
            : 'Configure a restricted Stripe key with read access to Invoices.',
      })
      return
    }
    if (reading) {
      res.status(409).json({ error: 'A Stripe invoice check is already in progress.' })
      return
    }
    const cancel = new AbortController()
    const closed = () => cancel.abort()
    res.once('close', closed)
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(18_000)])
    reading = true
    try {
      const batch = await listInvoices(
        options.fetcher ?? fetch,
        env.OPENDAWN_STRIPE_READ_KEY!,
        access,
        timeZone,
        signal,
      )
      if (!res.destroyed) res.json(batch)
    } catch (err) {
      if (res.destroyed) return
      const error =
        err instanceof InvoiceError
          ? err
          : signal.aborted
            ? new InvoiceError(504, 'The Stripe invoice check timed out. Try again later.')
            : new InvoiceError(502, 'Couldn’t read Stripe invoices. Check your connection or import a CSV.')
      res.status(error.status).json({ error: error.message })
    } finally {
      res.removeListener('close', closed)
      reading = false
    }
  })
  return router
}
