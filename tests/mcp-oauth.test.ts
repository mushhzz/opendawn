import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { listen } from '../server/app.ts'
import { hostedMcp } from '../shared/mcp-catalog.ts'
import type { McpSignInRequest } from '../shared/mcp.ts'
import { appFixture } from './harness.ts'
import { syntheticMcp } from './mcp-oauth-fixture.ts'

const catalog = { source: 'catalog', provider: 'linear' } as const
async function fixture(t: TestContext) {
  const {
    worker: { kit },
    store,
    server,
  } = await appFixture(t)
  const p = syntheticMcp()
  t.after(p.restore)
  const signal = AbortSignal.timeout(6000)
  const list = () => kit.list().filter((c) => c.kind === 'mcp')
  function offer(input: McpSignInRequest = catalog) {
    const { handle, launch } = kit.offerMcp(input)
    const start = () => kit.launchMcp(launch.split('/').at(-1)!, 4417, signal)
    const activate = () => kit.activateMcp(handle)
    const poll = () => kit.pollMcp(handle, signal)
    const cancel = () => kit.cancelMcp(handle)
    async function signIn() {
      activate()
      const url = new URL(await start())
      const callback = p.authorize(url)
      const state = callback.searchParams.get('state')!
      assert.notEqual(state, handle)
      assert.ok(!launch.includes(state) && !launch.includes(handle))
      assert.equal(url.searchParams.get('scope'), 'read')
      return (iss: unknown = p.origin, denied = false) => kit.finishMcp(state, 'fake-code', iss, denied, signal)
    }
    return { start, activate, poll, cancel, signIn, handle, launch }
  }
  async function connect(input?: McpSignInRequest) {
    const attempt = offer(input)
    const finish = await attempt.signIn()
    await finish()
    const response = await attempt.poll()
    assert.equal(response.status, 'connected')
    return response.id
  }
  function proposal(connectorId: string) {
    return kit.propose({ type: 'call_tool', connectorId, tool: 'find_issue', args: {} })
  }
  function checkStorage() {
    const saved = store.db.prepare('SELECT * FROM opendawn_connector').all()
    assert.doesNotMatch(JSON.stringify([saved, list()]), /fixture-private|fake-code|local-client/)
  }
  return { p, kit, list, offer, connect, proposal, checkStorage, server }
}

test('directory browsing is local and sign-in needs an independent click, callback and final poll', async (t) => {
  const { kit, offer, p, list, checkStorage } = await fixture(t)
  assert.equal(new Set(hostedMcp.map((s) => s.id)).size, hostedMcp.length)
  for (const service of hostedMcp) {
    const a = offer({ source: 'catalog', provider: service.id })
    assert.deepEqual(await a.poll(), { status: 'waiting' })
    a.cancel()
  }
  assert.throws(() => offer({ ...catalog, provider: 'unknown' }))
  const pending = offer()
  const launch = pending.start()
  pending.cancel()
  await assert.rejects(launch)
  assert.deepEqual(p.log, [])
  const a = offer()
  const finish = await a.signIn()
  await assert.rejects(a.start())
  assert.throws(a.activate)
  await assert.rejects(kit.finishMcp(a.handle, 'fake-code', p.origin, false, AbortSignal.timeout(500)))
  assert.equal(p.log.length, 3)
  assert.equal(p.log.at(-1), 'register')
  assert.equal((await a.poll()).status, 'waiting')
  await finish()
  await assert.rejects(finish(), /cancelled/)
  assert.deepEqual(list(), [])
  assert.deepEqual(p.log.slice(2), ['register', 'authorization_code'])
  const status = await a.poll()
  assert.equal(status.status, 'connected')
  assert.equal(status.name, 'Linear')
  assert.equal(list()[0].oauth, true)
  assert.equal(list()[0].tools?.length, 2)
  assert.deepEqual(p.log.slice(4), ['initialize', 'notifications/initialized', 'tools/list'])
  await assert.rejects(a.poll())
  assert.throws(() => offer(), /already connected/)
  checkStorage()
  kit.disconnect(status.id)
  assert.deepEqual(list(), [])
})

test('discovery rejects changed origins, app redirects, scope and PKCE metadata before disclosing credentials', async (t) => {
  const { offer, p, list } = await fixture(t)
  const { data, resource } = p.config
  const other = 'https://other.example'
  for (const [field, value] of Object.entries({
    issuer: other,
    authorization_endpoint: other + '/login',
    token_endpoint: p.origin + '/token?user=secret',
    registration_endpoint: 'https://user:secret@mcp.linear.app/register',
    code_challenge_methods_supported: ['plain'],
    response_types_supported: ['token'],
    token_endpoint_auth_methods_supported: ['private_key_jwt'],
  })) {
    const original = Reflect.get(data, field)
    Reflect.set(data, field, value)
    const a = offer()
    a.activate()
    await assert.rejects(a.start())
    await assert.rejects(a.poll())
    Reflect.set(data, field, original)
  }
  const normal = structuredClone(resource)
  for (const change of [
    { resource: other },
    { authorization_servers: [other] },
    { scopes_supported: ['write'] },
  ]) {
    Object.assign(resource, change)
    const a = offer()
    a.activate()
    await assert.rejects(a.start())
    Object.assign(resource, normal)
  }
  assert.ok(!p.log.includes('register'))
  p.config.badRedirect = true
  const a = offer()
  a.activate()
  await assert.rejects(a.start(), /pre-registered/)
  assert.equal(p.log.at(-1), 'register')
  assert.deepEqual(list(), [])
})

test('recoverable sign-in failures never save a grant, credentials or an echoed tool definition', async (t) => {
  const { offer, p, list, checkStorage } = await fixture(t)
  for (const [issuer, denied] of [
    [p.origin, true],
    ['https://other.example', false],
  ] as const) {
    const a = offer()
    const finish = await a.signIn()
    await assert.rejects(finish(issuer, denied))
    await assert.rejects(a.poll(), /declined|unverified/)
    await assert.rejects(finish())
  }
  assert.ok(!p.log.includes('authorization_code'))
  for (const bad of [{ scope: 'read write' }, { tokenType: 'MAC' }, { expires: -1 }]) {
    Object.assign(p.config, { scope: 'read', tokenType: 'Bearer', expires: 3600 }, bad)
    const a = offer()
    const finish = await a.signIn()
    await assert.rejects(finish())
    await assert.rejects(a.poll(), /unexpected permissions|valid access token/)
  }
  assert.ok(!p.log.includes('initialize'))
  Object.assign(p.config, { expires: 3600, echo: true })
  const attempt = offer()
  await (
    await attempt.signIn()
  )()
  await assert.rejects(attempt.poll(), /private connection data/)
  assert.deepEqual(list(), [])
  checkStorage()
})

test('custom and imported OAuth require a trusted bare HTTPS endpoint and preserve tool restrictions', async (t) => {
  const { p, kit, offer, connect, list, checkStorage } = await fixture(t)
  const custom = { source: 'custom', name: 'Acme', url: p.url } as const
  assert.throws(() => offer(custom), /trusted/)
  for (const url of [p.url + '?token=secret', p.url + '#foo', 'https://localhost/mcp', 'http://127.0.0.1/mcp'])
    assert.throws(() => offer({ ...custom, url, trustedOrigin: new URL(url).origin }))
  const { candidates, batch } = kit.previewMcp({
    source: 'custom',
    config: JSON.stringify({
      mcpServers: {
        Private: { url: p.url, headers: { authorization: 'fixture-private-header' } },
        Variable: { url: p.url + '/${NAME:-private}' },
        Local: { command: 'never-execute' },
        Team: { url: p.url, enabled_tools: ['find_issue'] },
      },
    }),
  })
  assert.deepEqual(
    candidates.map((c) => !!c.canSignIn),
    [false, false, false, true],
  )
  const imported = (index: number) => ({
    source: 'import' as const,
    batch,
    id: candidates[index].id!,
    name: 'Team',
  })
  for (const i of [0, 1, 2]) assert.throws(() => offer(imported(i)))
  offer(imported(3)).cancel()
  assert.deepEqual(p.log, [])
  p.config.data.token_endpoint_auth_methods_supported = ['client_secret_basic']
  await connect(imported(3))
  assert.throws(() => offer(imported(3)), /expired/)
  assert.deepEqual(
    list()[0].tools?.map((tool) => tool.name),
    ['find_issue'],
  )
  p.config.data.token_endpoint_auth_methods_supported = ['client_secret_post']
  await connect({ ...custom, trustedOrigin: p.origin })
  assert.equal(list().length, 2)
  checkStorage()
})

test('a policy change overrides a saved origin and aborts pending sign-in before discovery', async (t) => {
  const previous = process.env.OPENDAWN_MCP_ORIGINS
  t.after(() => {
    if (previous === undefined) delete process.env.OPENDAWN_MCP_ORIGINS
    else process.env.OPENDAWN_MCP_ORIGINS = previous
  })
  const { p, offer, list } = await fixture(t)
  const a = offer()
  process.env.OPENDAWN_MCP_ORIGINS = 'https://allowed.example'
  assert.throws(() => offer(), /trusted/)
  a.activate()
  await assert.rejects(a.start(), /trusted/)
  assert.deepEqual(p.log, [])
  assert.deepEqual(list(), [])
})

test('cancellation and reset invalidate callbacks even with an in-flight token exchange', async (t) => {
  const { p, offer, list, kit } = await fixture(t)
  for (const reset of [false, true]) {
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    p.config.beforeToken = async () => {
      started.resolve()
      await gate.promise
    }
    const a = offer()
    const finish = await a.signIn()
    const pending = finish()
    await started.promise
    if (reset) kit.finishReset()
    else a.cancel()
    gate.resolve()
    await assert.rejects(pending)
    await assert.rejects(a.poll())
    await assert.rejects(finish())
  }
  assert.deepEqual(list(), [])
  assert.ok(!p.log.includes('initialize'))
})

test('two approved calls share a refresh, cancellation does not lose a rotated token, disconnect stops refresh', async (t) => {
  const { p, connect, kit, proposal, checkStorage, list } = await fixture(t)
  p.config.expires = 1
  const id = await connect()
  for (const disconnect of [false, true]) {
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    p.config.beforeToken = async () => {
      started.resolve()
      await gate.promise
    }
    const stop = new AbortController()
    const first = kit.executeApproved(proposal(id), 'one-' + disconnect, stop.signal)
    await started.promise
    const other = kit.executeApproved(proposal(id), 'two-' + disconnect)
    if (disconnect) kit.disconnect(id)
    else stop.abort()
    gate.resolve()
    await assert.rejects(first)
    if (disconnect) await assert.rejects(other)
    else assert.equal((await other).output, 'Found an issue.')
    checkStorage()
  }
  assert.deepEqual(list(), [])
  assert.equal(p.log.filter((op) => op === 'refresh_token').length, 2)
  assert.equal(p.log.filter((op) => op === 'tools/call').length, 1)
})

test('preflight 401 refreshes once, an uncertain tools/call is never replayed', async (t) => {
  const { p, connect, proposal, kit, checkStorage } = await fixture(t)
  const id = await connect()
  Object.assign(p.config, { fail: 'tools/list', failCount: 1 })
  assert.equal((await kit.executeApproved(proposal(id), 'ok')).output, 'Found an issue.')
  Object.assign(p.config, { fail: 'tools/call', failCount: 1 })
  const call = proposal(id)
  await assert.rejects(kit.executeApproved(call, 'failed'), /denied access/)
  await assert.rejects(kit.executeApproved(call, 'again'), /already been used/)
  assert.equal(p.log.filter((op) => op === 'refresh_token').length, 1)
  assert.equal(p.log.filter((op) => op === 'tools/call').length, 2)
  checkStorage()
})

test('only the callback accepts a cross-site return and strips all query parameters', async (t) => {
  const { server, p, offer, list } = await fixture(t)
  const host = await listen(server)
  const root = host + '/api/connectors/mcp/oauth'
  const cross = { origin: 'https://other.example', 'sec-fetch-site': 'cross-site' }
  const a = offer()
  for (const name of ['offer', 'activate', 'poll', 'cancel']) {
    const response = await fetch(root + '/' + name, { method: 'POST', headers: { ...cross, 'x-opendawn': '1' } })
    assert.equal(response.status, 403)
  }
  for (const headers of [cross, { purpose: 'prefetch' }, { 'sec-fetch-dest': 'image' }] as HeadersInit[])
    assert.equal((await fetch(host + a.launch, { headers })).status, 403)
  assert.deepEqual(p.log, [])
  a.activate()
  const launch = await fetch(host + a.launch, { redirect: 'manual' })
  assert.equal(launch.status, 303)
  const callback = p.authorize(new URL(launch.headers.get('location')!))
  assert.equal(callback.origin, host)
  const response = await fetch(callback, { redirect: 'manual', headers: cross })
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('location'), callback.pathname)
  assert.doesNotMatch(await response.text(), /fake-code|fixture-private|state=/)
  assert.deepEqual(list(), [])
  assert.equal((await a.poll()).status, 'connected')
})
