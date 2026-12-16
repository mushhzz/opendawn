import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { appFixture } from './harness.ts'

const localFetch = globalThis.fetch
const mcp = { name: 'Test server', url: 'http://127.0.0.1:50001/mcp' }
const scope =
  'openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send'
const options = { timeout: 8000 }

/** Provider replies are synthetic. Only requests to the test application's loopback port use the network. */
async function fixture(t: TestContext) {
  const saved = [process.env.OPENDAWN_GOOGLE_CLIENT_ID, process.env.OPENDAWN_GOOGLE_CLIENT_SECRET]
  process.env.OPENDAWN_GOOGLE_CLIENT_ID = 'synthetic-client'
  process.env.OPENDAWN_GOOGLE_CLIENT_SECRET = 'synthetic-secret'
  t.after(() => {
    for (const [i, name] of ['OPENDAWN_GOOGLE_CLIENT_ID', 'OPENDAWN_GOOGLE_CLIENT_SECRET'].entries()) {
      if (saved[i] === undefined) delete process.env[name]
      else process.env[name] = saved[i]
    }
  })
  const calls: string[] = []
  const pauses = new Map<string, (signal: AbortSignal) => Promise<void>>()
  function delayOnce(stage: string) {
    const entered = Promise.withResolvers<AbortSignal>()
    const released = Promise.withResolvers<void>()
    pauses.set(stage, async (signal) => {
      pauses.delete(stage)
      entered.resolve(signal)
      // A provider can deliver a complete reply even after cancellation.
      await released.promise
    })
    return { entered: entered.promise, release: released.resolve }
  }
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
    const log = async (stage: string) => {
      calls.push(stage)
      assert.ok(init.signal)
      await pauses.get(stage)?.(init.signal)
    }
    const url = String(input)
    if (url === mcp.url) {
      if (init.method === 'DELETE') {
        await log('close')
        return new Response(null, { status: 204 })
      }
      const { id, method } = JSON.parse(String(init.body))
      await log(method)
      const rpc = (result: unknown) =>
        Response.json({ jsonrpc: '2.0', id, result }, { headers: { 'Mcp-Session-Id': 'fixture' } })
      if (method === 'initialize') return rpc({ protocolVersion: '2025-06-18', capabilities: { tools: {} } })
      if (method === 'notifications/initialized') return new Response(null, { status: 202 })
      if (method === 'tools/list') return rpc({ tools: [{ name: 'lookup', inputSchema: { type: 'object' } }] })
      if (method === 'tools/call') return rpc({ content: [{ type: 'text', text: 'Synthetic result' }] })
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      const params = new URLSearchParams(String(init.body))
      const code = params.get('code')
      await log(code ? 'token' : 'refresh')
      return Response.json({
        access_token: code || 'renewed',
        refresh_token: 'refresh-token',
        token_type: 'Bearer',
        scope,
        expires_in: code === 'short' ? 5 : 3600,
      })
    }
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
      await log('profile')
      const account = new Headers(init.headers).get('Authorization') === 'Bearer other' ? 'second' : 'first'
      return Response.json({ email: account + '@example.org', email_verified: true, sub: account })
    }
    if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?')) {
      await log('mail')
      return Response.json({ messages: [] })
    }
    throw Error('Unexpected provider call in connector lifecycle fixture.')
  })
  const { listen } = await import('../server/app.ts')
  const app = await appFixture(t)
  const origin = await listen(app.server)
  const request = (path: string, body?: object, method = body ? 'POST' : 'GET') =>
    localFetch(origin + '/api/' + path, {
      method,
      headers: { Origin: origin, 'X-OpenDawn': '1', 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
  const reset = async () => assert.equal((await request('reset', { confirm: 'DELETE' })).status, 204)
  const start = async (sendMail = false) => {
    const response = await request('connectors/google', { services: ['gmail'], sendMail })
    assert.equal(response.status, 200)
    const { url } = (await response.json()) as { url: string }
    return new URL(url).searchParams.get('state')!
  }
  const finish = async (state: string, code = 'first') => {
    const response = await request('connectors/google/callback?code=' + code + '&state=' + state)
    assert.equal(response.status, 302)
    return response.headers.get('location')
  }
  return { app, kit: app.worker.kit, origin, calls, delayOnce, request, reset, start, finish }
}

test('workspace reset waits for every active upload and releases failed uploads', options, async (t) => {
  const { origin, app, reset, request } = await fixture(t)
  async function upload(name: string) {
    const incoming = once(app.server, 'request')
    const client = httpRequest(origin + '/api/attachments?name=' + name, {
      method: 'POST',
      headers: { Origin: origin, 'X-OpenDawn': '1', 'Content-Type': 'application/octet-stream', 'Content-Length': 2 },
    })
    const result = once(client, 'response')
    client.write('A')
    await incoming
    return async () => {
      client.end('B')
      const [response] = await result
      response.resume()
      return response.statusCode
    }
  }
  const first = await upload('ok.txt')
  const second = await upload('invalid.png')
  const attempt = () => request('reset', { confirm: 'DELETE' })
  const both = await attempt()
  const accepted = await first()
  const remaining = await attempt()
  const rejected = await second()
  assert.equal(both.status, 409)
  assert.match(await both.text(), /Wait for attachments/)
  assert.equal(accepted, 200)
  assert.equal(remaining.status, 409)
  assert.equal(rejected, 400)
  assert.equal(app.store.all('attachments').length, 1)
  await reset()
  assert.deepEqual(app.store.all('attachments'), [])
  assert.equal(app.store.db.prepare('SELECT count(*) AS n FROM file_blobs').get()?.n, 0)
})

test(
  'reset cancels discovery, rejects late replies and allows a fresh connection with the same name',
  options,
  async (t) => {
    const { request, delayOnce, reset, kit, calls } = await fixture(t)
    const close = delayOnce('close')
    const pending = request('connectors/mcp', mcp)
    await close.entered
    try {
      assert.equal((await request('connectors/mcp', mcp)).status, 400)
      assert.equal(calls.filter((c) => c === 'initialize').length, 1)
      await reset()
      assert.deepEqual(
        kit.list().map((c) => c.builtin),
        ['inbox'],
      )
      assert.equal((await request('connectors/mcp', mcp)).status, 200)
    } finally {
      close.release()
    }
    const stale = await pending
    assert.equal(stale.status, 400)
    assert.match(await stale.text(), /reset/)
    assert.equal(kit.list().filter((c) => c.kind === 'mcp').length, 1)
    assert.equal(calls.includes('tools/call'), false)
  },
)

test(
  'closing a pending setup request cancels discovery before the server saves credentials',
  options,
  async (t) => {
    const { origin, delayOnce, kit } = await fixture(t)
    const client = new AbortController()
    const listing = delayOnce('tools/list')
    const setup = localFetch(origin + '/api/connectors/mcp', {
      method: 'POST',
      headers: { Origin: origin, 'X-OpenDawn': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(mcp),
      signal: client.signal,
    })
    const signal = await listing.entered
    const cancelled = once(signal, 'abort')
    try {
      client.abort()
      await assert.rejects(setup, { name: 'AbortError' })
      await cancelled
    } finally {
      listing.release()
    }
    const fresh = await kit.connectMcp(mcp)
    assert.deepEqual(
      kit.list().filter((c) => c.kind === 'mcp'),
      [fresh],
    )
  },
)

test('reset invalidates unused OAuth state and signal-ignoring, in-flight requests', options, async (t) => {
  const { kit, request, start, finish, delayOnce, reset, calls } = await fixture(t)
  const stale = await start(true)
  const pendingState = await start(true)
  const profile = delayOnce('profile')
  const discovery = delayOnce('initialize')
  const google = finish(pendingState)
  const tool = request('connectors/mcp', mcp)
  const signals = await Promise.all([profile.entered, discovery.entered])
  try {
    assert.equal(await finish(pendingState), '/?google=failed')
    await reset()
    assert.ok(signals.every((s) => s.aborted))
    assert.equal(await finish(stale), '/?google=failed')
    assert.equal(calls.filter((c) => c === 'token').length, 1)
    assert.equal(await finish(await start()), '/?google=connected')
  } finally {
    profile.release()
    discovery.release()
  }
  assert.equal(await google, '/?google=failed')
  assert.equal((await tool).status, 400)
  assert.deepEqual(
    kit.list().map((c) => c.name),
    ['Local inbox', 'first@example.org'],
  )
  assert.deepEqual(kit.list().at(-1)?.actions, [])
})

test(
  'a stale grant cannot replace a newer choice or undo disconnect, other accounts remain usable',
  options,
  async (t) => {
    const { request, kit, start, finish } = await fixture(t)
    const moreAccess = await start(true)
    const unrelated = await start()
    assert.equal(await finish(await start()), '/?google=connected')
    assert.equal(await finish(moreAccess), '/?google=failed')
    const first = kit.list().at(-1)!
    assert.deepEqual(first.actions, [])
    const pending = await start(true)
    assert.equal((await request('connectors/' + first.id, {}, 'DELETE')).status, 204)
    assert.equal(await finish(pending), '/?google=failed')
    assert.equal(await finish(unrelated, 'other'), '/?google=connected')
    assert.deepEqual(
      kit.list().map((c) => c.name),
      ['Local inbox', 'second@example.org'],
    )
    assert.equal(await finish(await start(true)), '/?google=connected')
    assert.deepEqual(kit.list().at(-1)?.actions, ['send_email'])
  },
)

test('reset interrupts shared token refresh and drops stale multi-source search results', options, async (t) => {
  const { request, kit, start, finish, calls, delayOnce, reset } = await fixture(t)
  assert.equal(await finish(await start(), 'short'), '/?google=connected')
  const refresh = delayOnce('refresh')
  const search = assert.rejects(kit.search(''), /reset/)
  const current = await refresh.entered
  try {
    await reset()
    assert.equal(current.aborted, true)
  } finally {
    refresh.release()
  }
  await search
  assert.equal(calls.includes('mail'), false)
  assert.equal(await finish(await start()), '/?google=connected')
  const tool = await kit.connectMcp(mcp)
  const slow = delayOnce('mail')
  const result = kit.search('lookup')
  await slow.entered
  try {
    assert.equal((await request('connectors/' + tool.id, {}, 'DELETE')).status, 204)
  } finally {
    slow.release()
  }
  assert.deepEqual((await result).items, [])
})

test('disconnect and reset cannot interrupt an approved action awaiting its receipt', options, async (t) => {
  const { request, kit, delayOnce, calls } = await fixture(t)
  const tool = await kit.connectMcp(mcp)
  const action = { type: 'call_tool', connectorId: tool.id, tool: 'lookup', args: {} }
  const review = await request('approvals', { channel: 'everything', action })
  const { id, updatedAt } = (await review.json()) as { id: string; updatedAt: number }
  const result = delayOnce('tools/call')
  const approved = request('approvals/' + id + '/decide', { decision: 'approve', updatedAt })
  await result.entered
  try {
    assert.equal((await request('connectors/' + tool.id, {}, 'DELETE')).status, 409)
    assert.equal((await request('reset', { confirm: 'DELETE' })).status, 409)
  } finally {
    result.release()
  }
  const final = await approved
  assert.equal(final.status, 200)
  assert.equal(((await final.json()) as { state: string }).state, 'approved')
  assert.equal(calls.filter((v) => v === 'tools/call').length, 1)
  assert.equal((await request('connectors/' + tool.id, {}, 'DELETE')).status, 204)
})

test('a failed inbox setup rolls back reset and leaves previous sessions usable', options, async (t) => {
  const { app, kit, request, start, finish, reset } = await fixture(t)
  const tool = await kit.connectMcp(mcp)
  const action = { type: 'call_tool', connectorId: tool.id, tool: 'lookup', args: {} }
  const card = await request('approvals', { channel: 'everything', action })
  const { id } = (await card.json()) as { id: string }
  const proposal = app.store.proposal(id)
  const signup = await start()
  const inbox = kit.inboxPath
  writeFileSync(
    join(inbox, 'note.eml'),
    [
      'From: Test <test@example.org>',
      'Subject: Synthetic note',
      'Date: ' + new Date().toUTCString(),
      '',
      'Review me.',
    ].join('\r\n'),
  )
  const rows = (await (await request('inbox', {})).json()) as { rows: { key: string }[] }
  const key = rows.rows[0].key
  const previous = { revision: app.store.revision, messages: app.store.all('messages'), connectors: kit.list() }
  renameSync(inbox, inbox + '-saved')
  writeFileSync(inbox, 'Unexpected file')
  try {
    const failed = await request('reset', { confirm: 'DELETE' })
    assert.equal(failed.status, 400)
    assert.match(await failed.text(), /built-in folder/)
    assert.equal(readFileSync(inbox, 'utf8'), 'Unexpected file')
  } finally {
    unlinkSync(inbox)
    renameSync(inbox + '-saved', inbox)
  }
  assert.deepEqual(app.store.all('messages'), previous.messages)
  assert.deepEqual(kit.list(), previous.connectors)
  assert.equal(app.store.revision, previous.revision)
  assert.deepEqual(app.store.proposal(id), proposal)
  const marked = await request('inbox/mark', { keys: [key], done: true })
  assert.equal(marked.status, 200)
  const { keysByPrevious } = (await marked.json()) as { keysByPrevious: Record<string, string> }
  const updatedKey = keysByPrevious[key]
  assert.equal(await finish(signup), '/?google=connected')
  assert.ok((await kit.search('lookup')).items.some((item) => item.connectorId === tool.id))
  await reset()
  assert.deepEqual(
    kit.list().map((c) => c.builtin),
    ['inbox'],
  )
  assert.notEqual(kit.list()[0].id, previous.connectors[0].id)
  assert.equal(app.store.get('approvals', id), undefined)
  assert.throws(() => app.store.proposal(id), /no longer available/)
  assert.equal((await request('inbox/mark', { keys: [updatedKey], done: false })).status, 409)
  await assert.rejects(kit.executeApproved(proposal, id), /no longer available/)
  assert.equal(existsSync(join(inbox, 'note.eml')), true)
})

test('reconnecting cannot replace an account until its active approval settles', options, async (t) => {
  const { app, kit, request, start, finish } = await fixture(t)
  assert.equal(await finish(await start(true)), '/?google=connected')
  const connector = kit.list().at(-1)!
  const action = {
    type: 'send_email',
    connectorId: connector.id,
    subject: 'Test',
    body: 'Draft',
    to: ['recipient@example.org'],
  }
  const card = await request('approvals', { channel: 'everything', action })
  const { id } = (await card.json()) as { id: string }
  // Simulate the in-flight state without ever invoking a mail action.
  app.store.patch('approvals', id, { state: 'running' })
  assert.equal(await finish(await start()), '/?google=failed')
  assert.deepEqual(kit.list().at(-1), connector)
  app.store.patch('approvals', id, { state: 'failed' })
  assert.equal(await finish(await start()), '/?google=connected')
  assert.notEqual(kit.list().at(-1)?.id, connector.id)
  assert.deepEqual(kit.list().at(-1)?.actions, [])
})

test(
  'a Mac reset drops the previous consent session but accepts the next verified peer',
  {
    ...options,
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    const { app, kit, origin, reset } = await fixture(t)
    const locator = join(app.dir, '.apple-' + new URL(origin).port + '.json')
    for (let n = 0; n < 100 && !existsSync(locator); n++) await wait(5)
    async function peer() {
      const { socket, secret } = JSON.parse(readFileSync(locator, 'utf8')) as { socket: string; secret: string }
      const stream = createConnection(socket)
      const lines = createInterface({ input: stream })[Symbol.asyncIterator]()
      const next = async () => JSON.parse((await lines.next()).value as string)
      const send = (payload: object) => stream.write(JSON.stringify(payload) + '\n')
      const { challenge } = await next()
      const proof = createHmac('sha256', Buffer.from(secret, 'base64'))
        .update('opendawn-apple-v1:client:' + challenge)
        .digest('hex')
      send({ type: 'pair', proof })
      assert.deepEqual((await next()).services, [])
      send({ type: 'status', allowed: [] })
      return { stream, send, next }
    }
    const before = await peer()
    const closed = once(before.stream, 'close')
    await reset()
    await closed
    assert.equal(kit.options().appleAvailable, false)
    const fresh = await peer()
    fresh.send({ type: 'enable', service: 'calendar', id: crypto.randomUUID() })
    const result = await fresh.next()
    assert.equal(result.type, 'enabled')
    assert.equal(kit.list().find((c) => c.apple === 'calendar')?.id, result.connectorId)
    fresh.stream.end()
  },
)
