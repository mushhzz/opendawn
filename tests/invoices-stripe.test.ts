import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import express from 'express'
import { invoiceRouter } from '../server/invoices.ts'
import { invoiceMoney, stripeRowLimit, type InvoiceBatch } from '../shared/invoices.ts'
import { canDraft, reminderDraft } from '../src/plugins/invoiceData.ts'

// Construct unmistakably synthetic examples for the format checks. The test transport never sends them to Stripe.
const sampleKey = (kind: 'rk' | 'sk' | 'pk', mode: 'live' | 'test') => [kind, mode, '0'.repeat(28)].join('_')
const key = sampleKey('rk', 'test')
const invoice = {
  id: 'in_01',
  object: 'invoice',
  number: 'INV-17',
  customer_name: 'North Press',
  customer_email: 'office@north.example.org',
  due_date: Date.parse('2031-08-02T15:00:00Z') / 1000,
  status: 'open',
  livemode: false,
  currency: 'usd',
  collection_method: 'send_invoice',
  amount_remaining: 2750,
  amount_due: 7900,
  invoice_pdf: 'https://secret.invalid/invoice.pdf',
  metadata: { sensitive: 'should-never-leave' },
  description: 'private text',
  hosted_invoice_url: 'https://payment.invalid',
}
const page = (data: object[] = [invoice], has_more = false) => Response.json({ object: 'list', data, has_more })
async function fixture(
  t: TestContext,
  fetcher: typeof fetch,
  env: NodeJS.ProcessEnv = { OPENDAWN_STRIPE_READ_KEY: key },
) {
  const app = express()
  app.use(express.json())
  app.use('/api/invoices', invoiceRouter({ env, fetcher }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  const api = origin + '/api/invoices'
  const post = (body: unknown = { timeZone: 'Australia/Melbourne' }, suffix = '', header = '1') =>
    fetch(api + '/stripe' + suffix, {
      method: 'POST',
      headers: { 'X-OpenDawn': header, 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify(body),
    })
  return { api, post, env }
}

test('Stripe reads require a restricted server key, explicit checked POST and online availability', async (t) => {
  let calls = 0
  const { api, post, env } = await fixture(
    t,
    async () => {
      calls++
      return page()
    },
    {},
  )
  for (const [configured, status] of [
    [undefined, 'missing'],
    [sampleKey('sk', 'live'), 'invalid'],
    [sampleKey('pk', 'test'), 'invalid'],
    [sampleKey('rk', 'live') + '\ninvalid', 'invalid'],
    [key, 'test'],
    [sampleKey('rk', 'live'), 'live'],
  ] as const) {
    env.OPENDAWN_STRIPE_READ_KEY = configured
    const response = await fetch(api)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await response.json(), { stripe: status })
    if (status === 'invalid' || status === 'missing') assert.equal((await post()).status, 403)
  }
  env.OPENDAWN_LOCAL_ONLY = '1'
  assert.deepEqual(await (await fetch(api)).json(), { stripe: 'disabled' })
  assert.equal((await post()).status, 403)
  delete env.OPENDAWN_LOCAL_ONLY
  assert.equal((await fetch(api + '/stripe')).status, 404)
  assert.equal((await post({ url: 'https://other.invalid' })).status, 400)
  assert.equal((await post({ key: sampleKey('sk', 'live') })).status, 400)
  assert.equal((await post({ timeZone: 'Mars/Red' })).status, 400)
  assert.equal((await post({}, '?cursor=arbitrary')).status, 400)
  assert.equal((await post({}, '', '')).status, 400)
  assert.equal(calls, 0)
})

test('Stripe fixed-origin GET maps remaining balances and due dates, separates automatic collection, and drops confidential data', async (t) => {
  const requests: Array<{ url: URL; init?: RequestInit }> = []
  const { api, post } = await fixture(t, async (input, init) => {
    requests.push({ url: new URL(String(input)), init })
    if (requests.length === 1)
      return page(
        [invoice, { ...invoice, id: 'in_02', amount_remaining: 0 }, { ...invoice, id: 'in_03', status: 'paid' }],
        true,
      )
    return page([
      {
        ...invoice,
        id: 'in_04',
        currency: 'isk',
        amount_remaining: 3400,
        due_date: null,
        collection_method: 'charge_automatically',
      },
      {
        ...invoice,
        id: 'in_05',
        currency: 'jpy',
        amount_remaining: 12000,
        customer_email: 'not valid',
        number: null,
      },
      { ...invoice, id: 'in_06', amount_remaining: -1 },
      { ...invoice, id: 'in_07', currency: 'notmoney' },
    ])
  })
  assert.deepEqual(await (await fetch(api)).json(), { stripe: 'test' })
  assert.equal(requests.length, 0)
  const response = await post()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const raw = await response.text()
  for (const secret of [
    key,
    invoice.invoice_pdf,
    invoice.description,
    invoice.metadata.sensitive,
    invoice.hosted_invoice_url,
    'not valid',
  ])
    assert.ok(!raw.includes(secret))
  const batch = JSON.parse(raw) as InvoiceBatch
  assert.equal(batch.source, 'stripe')
  assert.equal(batch.mode, 'test')
  assert.equal(batch.items.length, 3)
  assert.equal(batch.ignored, 2)
  assert.equal(batch.invalid, 2)
  assert.equal(batch.truncated, false)
  const [first, automatic, missing] = batch.items
  assert.equal(first.due, '2031-08-03')
  assert.equal(first.id, 'in_01')
  assert.equal(invoiceMoney(first), 'USD 27.50')
  assert.equal(first.recipient, 'office@north.example.org')
  assert.match(reminderDraft(first, batch).subject, /^\[Test\].*INV-17$/)
  assert.equal(invoiceMoney(automatic), 'ISK 34')
  assert.equal(canDraft(automatic), false)
  assert.equal(automatic.due, undefined)
  assert.equal(invoiceMoney(missing), 'JPY 12,000')
  assert.equal(canDraft(missing), false)
  assert.equal(requests.length, 2)
  for (const [i, { url, init }] of requests.entries()) {
    assert.equal(url.origin + url.pathname, 'https://api.stripe.com/v1/invoices')
    assert.equal(url.searchParams.get('status'), 'open')
    assert.equal(url.searchParams.get('limit'), '50')
    assert.equal(url.searchParams.get('starting_after'), i === 0 ? null : 'in_03')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + key)
    assert.equal(init?.method, 'GET')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.body, undefined)
    assert.equal(init?.cache, 'no-store')
    assert.ok(init?.signal)
  }
})

test('Stripe pagination caps four pages and marks a partial snapshot', async (t) => {
  let count = 0
  const { post } = await fixture(t, async () =>
    page(
      Array.from({ length: 50 }, () => ({ ...invoice, id: 'in_' + ++count })),
      true,
    ),
  )
  const batch = (await (await post()).json()) as InvoiceBatch
  assert.equal(count, stripeRowLimit)
  assert.equal(batch.items.length, stripeRowLimit)
  assert.equal(batch.truncated, true)
})

test('errors, invalid pages and provider failures never redirect, return partial rows or reflect upstream information', async (t) => {
  const attempts: Array<[() => Response, number]> = [
    [() => Response.json({ error: key }, { status: 403 }), 403],
    [() => new Response(key, { status: 429 }), 429],
    [() => Response.redirect('https://other.invalid'), 502],
    [() => new Response(key, { status: 500 }), 502],
    [() => new Response(key, { status: 200, headers: { 'content-type': 'text/html' } }), 502],
    [() => new Response(key, { status: 200, headers: { 'content-type': 'application/json' } }), 502],
    [
      () => new Response('x', { headers: { 'content-type': 'application/json', 'content-length': '20000000' } }),
      413,
    ],
    [() => page([{ ...invoice, livemode: true }]), 502],
    [() => page([{ ...invoice, id: 'in_ab&redirect=other' }], true), 502],
    [() => page([invoice, invoice]), 502],
    [() => page([], true), 502],
    [
      () => {
        throw new Error(key)
      },
      502,
    ],
  ]
  let run: () => Response = page
  const { post } = await fixture(t, async () => run())
  for (const [handler, status] of attempts) {
    run = handler
    const response = await post()
    assert.equal(response.status, status)
    const body = await response.text()
    assert.deepEqual(Object.keys(JSON.parse(body)), ['error'])
    assert.ok(!body.includes(key) && !body.includes(invoice.customer_email))
  }
})

test('overlapping Stripe clicks do not double-fetch and the next manual check can proceed', async (t) => {
  let count = 0
  const blocked = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const { post } = await fixture(t, async () => {
    count++
    started.resolve()
    await blocked.promise
    return page()
  })
  const first = post()
  await started.promise
  try {
    assert.equal((await post()).status, 409)
    assert.equal(count, 1)
  } finally {
    blocked.resolve()
  }
  assert.equal((await first).status, 200)
  assert.equal((await post()).status, 200)
  assert.equal(count, 2)
})
