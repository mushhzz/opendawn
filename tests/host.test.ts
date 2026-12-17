import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test, { type TestContext } from 'node:test'
import express from 'express'
import { hostStatus, installHost, linuxService, recordHostTick } from '../server/host/index.ts'
import { workspace } from './harness.ts'

function env(t: TestContext, name: string, value: string) {
  const previous = process.env[name]
  process.env[name] = value
  t.after(() => {
    if (previous === undefined) delete process.env[name]
    else process.env[name] = previous
  })
}

async function fixture(t: TestContext) {
  const store = workspace(t)
  const worker = { store }
  const app = express()
  // As in application(), the common desktop middleware sets the workspace
  // header. No model, account, app launcher or worker is started here.
  app.use((_req, res, next) => {
    res.set('X-OpenDawn-Workspace', store.workspaceId)
    next()
  })
  installHost(app, worker)
  const server = createServer(app)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = 'http://127.0.0.1:' + address.port + '/api/host'
  const send = globalThis.fetch
  const headers = { 'X-OpenDawn': '1', 'X-OpenDawn-Workspace': store.workspaceId }
  const get = (query = '', override: Record<string, string> = {}, method = 'GET') =>
    send(url + query, { method, headers: { ...headers, ...override }, redirect: 'error' })
  return { store, worker, get }
}

test('service identification requires the designated systemd invocation and the actual profile', () => {
  const dir = '/private/fixture'
  const configured = {
    OPENDAWN_HOST_MODE: 'linux-service',
    INVOCATION_ID: 'a'.repeat(32),
    STATE_DIRECTORY: dir,
    OPENDAWN_DATA_DIR: dir,
  }
  assert.equal(linuxService(dir, configured, 'linux'), true)
  assert.equal(linuxService(dir, configured, 'darwin'), false)
  assert.equal(linuxService('/other', configured, 'linux'), false)
  for (const key of Object.keys(configured))
    assert.equal(linuxService(dir, { ...configured, [key]: undefined }, 'linux'), false, key)
})

test('a heartbeat belongs to one worker, goes stale and is independent of background preferences', (t) => {
  const store = workspace(t)
  const worker = { store }
  const before = store.revision
  assert.equal(hostStatus(worker).scheduler, 'waiting')
  recordHostTick(worker)
  assert.equal(hostStatus(worker).scheduler, 'running')
  assert.equal(hostStatus({ store }).scheduler, 'waiting')
  assert.equal(hostStatus(worker, 'unchecked', Date.now() + 31_000).scheduler, 'stale')
  assert.equal(hostStatus(worker, 'unchecked', Date.now() - 31_000).scheduler, 'stale')
  assert.equal(store.revision, before)
  store.meta('preferences', { ...store.settings, background: false })
  assert.equal(hostStatus(worker).background, false)
  assert.equal(hostStatus(worker).scheduler, 'running')
})

test('host reads are scoped, secret-free and do not probe a model by default', async (t) => {
  const { store, worker, get } = await fixture(t)
  const secret = 'private-host-fixture'
  store.meta('preferences', { ...store.settings, name: secret, instructions: secret })
  env(t, 'OPENDAWN_CONNECTORS_KEY', secret)
  env(t, 'OPENDAWN_LOCAL_ONLY', '1')
  const fetch = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('Unexpected network call')
  })
  recordHostTick(worker)
  const revision = store.revision
  const head = await get('', { 'X-OpenDawn-Workspace': '' }, 'HEAD')
  assert.equal(head.status, 204)
  assert.equal(head.headers.get('x-opendawn-workspace'), store.workspaceId)
  const reply = await get()
  assert.equal(reply.status, 200)
  assert.match(reply.headers.get('cache-control') || '', /no-store/)
  const body = await reply.text()
  const status = JSON.parse(body)
  assert.equal(status.app, 'opendawn')
  assert.equal(status.scheduler, 'running')
  assert.equal(status.model, 'unchecked')
  assert.equal(status.localOnly, true)
  for (const value of [store.dir, store.workspaceId, secret, store.settings.model.model])
    assert.ok(!body.includes(value))
  for (const headers of [
    { 'X-OpenDawn': '' },
    { 'X-OpenDawn-Workspace': '' },
    { 'X-OpenDawn-Workspace': 'other' },
    { 'Tailscale-User-Login': 'someone' },
    { X_Forwarded_For: '127.0.0.1' },
    { Forwarded: 'for=localhost' },
  ] as Record<string, string>[])
    assert.equal((await get('?model=1', headers)).status, 403)
  for (const query of ['?model=0', '?model=1&model=1', '?model=1&url=http://elsewhere', '?other=1'])
    assert.equal((await get(query)).status, 400)
  assert.equal((await get('', {}, 'POST')).status, 404)
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(store.revision, revision)
})

test('an explicit model check reads only the local Ollama catalog and never returns its content', async (t) => {
  const { store, get } = await fixture(t)
  env(t, 'OPENDAWN_LOCAL_ONLY', '1')
  env(t, 'OPENDAWN_OLLAMA_URL', 'http://127.0.0.1:51413')
  env(t, 'OPENDAWN_OPENAI_API_KEY', 'fixture-private-api-key')
  let models: object[] = [{ name: store.settings.model.model }, { name: 'fixture-private-model' }]
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:51413/api/tags')
    assert.equal(init.redirect, 'error')
    assert.equal(init.method || 'GET', 'GET')
    assert.equal(new Headers(init.headers).has('Authorization'), false)
    assert.equal(init.body, undefined)
    return Response.json({ models })
  })
  async function model() {
    const result = await get('?model=1')
    assert.equal(result.status, 200)
    const body = await result.text()
    assert.doesNotMatch(body, /fixture-private|127\.0\.0\.1|qwen|api-key|cloud-fixture/)
    return JSON.parse(body).model
  }
  assert.equal(await model(), 'listed')
  models = [{ name: store.settings.model.model, remote_host: 'cloud-fixture' }]
  assert.equal(await model(), 'missing')
  models = []
  assert.equal(await model(), 'missing')
  process.env.OPENDAWN_OLLAMA_URL = 'https://external.invalid'
  assert.equal(await model(), 'unavailable')
  for (const provider of ['openai', 'claude', 'codex']) {
    store.meta('preferences', { ...store.settings, model: { provider, model: 'fixture-private-model' } })
    assert.equal(await model(), provider === 'openai' ? 'manual' : 'blocked')
  }
  process.env.OPENDAWN_LOCAL_ONLY = '0'
  assert.equal(await model(), 'hosted')
  assert.equal(fetch.mock.callCount(), 3)
})

test('a model result is discarded when the workspace or model changes during the check', async (t) => {
  const { store, get } = await fixture(t)
  env(t, 'OPENDAWN_OLLAMA_URL', 'http://127.0.0.1:51413')
  const original = store.settings
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    store.meta('preferences', { ...original, model: { provider: 'ollama', model: 'other' } })
    return Response.json({ models: [{ name: original.model.model }] })
  })
  assert.equal((await get('?model=1')).status, 409)
  fetch.mock.mockImplementation(async () => {
    store.meta('workspaceId', 'another-workspace')
    return Response.json({ models: [] })
  })
  assert.equal((await get('?model=1')).status, 409)
})
