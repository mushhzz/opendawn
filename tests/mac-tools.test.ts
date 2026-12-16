import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { listen } from '../server/app.ts'
import type { Stream } from '../server/worker.ts'
import { mainId } from '../shared/app.ts'
import { selectionLimit, replacementLimit, textOperations } from '../shared/mac-tools.ts'
import { appFixture } from './harness.ts'

async function setup(t: TestContext, stream?: Stream) {
  const app = await appFixture(
    t,
    stream ||
      async function* () {
        yield '{"text":"Edited passage."}'
      },
  )
  const host = await listen(app.server)
  const body = { text: '  Shorten this example.\n', operation: 'rewrite', model: app.store.settings.model.model }
  function post(input: unknown = body, extra: Record<string, string> = {}, signal?: AbortSignal) {
    return fetch(host + '/api/mac-tools/transform', {
      method: 'POST',
      body: JSON.stringify(input),
      signal,
      headers: {
        Origin: host,
        'Content-Type': 'application/json',
        'X-OpenDawn': '1',
        'X-OpenDawn-Workspace': app.store.workspaceId,
        ...extra,
      },
    })
  }
  const activity = (extra: Record<string, string> = {}) =>
    fetch(host + '/api/mac-tools/activity', {
      headers: { 'X-OpenDawn-Mac-Activity': '1', ...extra },
    })
  return { ...app, host, body, post, activity }
}

test('Mac activity reports one uncached boolean for live OpenDawn work and rejects browsers and proxy requests', async (t) => {
  const { activity, worker, host, store } = await setup(t)
  const path = host + '/api/mac-tools/activity'
  assert.equal((await fetch(path)).status, 403)
  assert.equal((await fetch(path, { method: 'HEAD', headers: { 'X-OpenDawn-Mac-Activity': '1' } })).status, 403)
  for (const headers of [
    { Origin: host },
    { Origin: 'https://example.org' },
    { 'Sec-Fetch-Site': 'same-origin' },
    { 'Sec-Fetch-Site': 'none' },
    { 'X-Forwarded-For': '100.64.10.1' },
    { 'X-OpenDawn-Mac-Activity': '0' },
  ] as Record<string, string>[])
    assert.equal((await activity(headers)).status, 403)
  async function expectActivity(expected: boolean) {
    const reply = await activity()
    assert.equal(reply.status, 200)
    assert.equal(reply.headers.get('cache-control'), 'no-store')
    assert.equal(reply.headers.get('x-opendawn-workspace'), null)
    assert.equal(reply.headers.get('etag'), null)
    assert.equal(await reply.text(), String(expected))
  }
  store.addMessage({ role: 'user', channel: mainId, text: 'PRIVATE conversation' })
  await expectActivity(false)
  const running = new AbortController()
  worker.active.set('PRIVATE job name', running)
  await expectActivity(true)
  running.abort()
  await expectActivity(false)
  worker.active.clear()
})

test('local text edits send only the reviewed passage to the selected Ollama model and persist no workspace content', async (t) => {
  const app = await setup(t)
  const { store: s, body } = app
  s.addMessage({ role: 'user', channel: mainId, text: 'PRIVATE conversation' })
  s.meta('preferences', { ...s.settings, instructions: 'PRIVATE instruction' })
  const revision = s.revision
  for (const operation of textOperations) {
    const response = await app.post({ ...body, operation })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('cache-control') || '', /no-store/)
    assert.deepEqual(await response.json(), { text: '  Edited passage.\n' })
    const request = app.calls.at(-1)!
    assert.deepEqual(request.config, { provider: 'ollama', model: body.model })
    assert.deepEqual(request.messages, [{ role: 'user', content: body.text }])
    assert.equal(request.responseFormat, 'json')
    assert.doesNotMatch(JSON.stringify(request), /PRIVATE/)
  }
  assert.equal(new Set(app.calls.map((c) => c.system)).size, 3)
  assert.equal(s.revision, revision)
  assert.equal(s.liveJobs().length, 0)
  assert.equal(s.all('approvals').length, 0)
  assert.equal(
    s.all('messages').some((m) => m.text.includes('Edited passage')),
    false,
  )
  const exported = await (await fetch(app.host + '/api/export')).text()
  assert.doesNotMatch(exported, /Shorten this example|Edited passage/)
})

test('the editing endpoint rejects other origins and workspaces, extra native commands, missing or changed local models and invalid text', async (t) => {
  const { body, post, store, calls, host } = await setup(t)
  for (const headers of [
    { Origin: '' },
    { Origin: 'https://example.org' },
    { 'X-OpenDawn': '0' },
    { 'X-OpenDawn-Workspace': '' },
    { 'X-OpenDawn-Workspace': 'different' },
    { 'X-Forwarded-For': '100.64.10.1' },
    { 'Content-Type': 'text/plain' },
    { 'Sec-Fetch-Site': 'cross-site' },
  ] as Record<string, string>[])
    assert.ok([403, 409].includes((await post(body, headers)).status))
  for (const invalid of [
    { token: 'private' },
    { app: 'OtherApp' },
    { operation: 'apply' },
    { operation: 'send' },
    { model: '' },
    { text: '' },
    { text: ' \t\n' },
    { text: '\u0000' },
    { text: 'unsafe\u202e' },
    { text: 'secret\ufffc' },
    { text: 'bad\ud800' },
    { text: 'a'.repeat(selectionLimit + 1) },
    { provider: 'codex' },
    { messages: [] },
  ])
    assert.equal((await post({ ...body, ...invalid })).status, 400)
  for (const path of ['apply', 'capture', 'select', 'run', 'status'])
    assert.equal((await fetch(host + '/api/mac-tools/' + path)).status, 404)
  assert.equal((await post({ ...body, model: 'other' })).status, 409)
  for (const provider of ['claude', 'codex', 'openai']) {
    store.meta('preferences', { ...store.settings, model: { provider, model: body.model } })
    assert.equal((await post()).status, 409)
  }
  assert.equal(calls.length, 0)
})

test('invalid or unsafe edits and provider errors cannot expose partial output, private details or editing instructions', async (t) => {
  const bad = [
    '{"text":"PRIVATE partial',
    '{"text":"PRIVATE", "apply":true}',
    JSON.stringify({ text: 'PRIVATE\u202e' }),
    JSON.stringify({ text: 'PRIVATE' + 'x'.repeat(replacementLimit) }),
    JSON.stringify({ text: '  ' }),
    'PRIVATE raw message',
  ]
  let status = 'invalid'
  const app = await setup(t, async function* () {
    if (status === 'provider') throw new Error('PRIVATE response')
    yield bad.shift()!
  })
  while (bad.length) {
    const result = await app.post()
    assert.equal(result.status, 422)
    assert.doesNotMatch(await result.text(), /PRIVATE/)
  }
  status = 'provider'
  const failed = await app.post()
  assert.equal(failed.status, 502)
  assert.doesNotMatch(await failed.text(), /PRIVATE/)
})

test(
  'cancel, model changes and service shutdown cannot complete an outstanding edit or start a duplicate',
  { timeout: 20000 },
  async (t) => {
    let started = Promise.withResolvers<void>()
    let cancelled = Promise.withResolvers<void>()
    let mode = 'wait'
    async function waitForStart(response: Promise<Response>) {
      await Promise.race([
        started.promise,
        response.then((value) => {
          throw new Error('Generation did not start. HTTP ' + value.status)
        }),
      ])
    }
    const app = await setup(t, async function* (request) {
      started.resolve()
      if (mode === 'wait') {
        try {
          await delay(10000, undefined, { signal: request.signal })
        } finally {
          cancelled.resolve()
        }
      } else {
        await delay(25)
      }
      yield '{"text":"LATE suggestion"}'
    })
    const controller = new AbortController()
    const pending = app.post(undefined, {}, controller.signal)
    await waitForStart(pending)
    assert.equal(await (await app.activity()).json(), true)
    assert.equal((await app.post()).status, 409)
    controller.abort()
    await assert.rejects(pending)
    await cancelled.promise
    assert.equal(await (await app.activity()).json(), false)
    const original = app.store.settings.model
    mode = 'change'
    started = Promise.withResolvers<void>()
    const next = app.post()
    await waitForStart(next)
    app.store.meta('preferences', { ...app.store.settings, model: { provider: 'claude', model: '' } })
    const changed = await next
    assert.equal(changed.status, 409)
    assert.doesNotMatch(await changed.text(), /LATE/)
    mode = 'wait'
    started = Promise.withResolvers<void>()
    cancelled = Promise.withResolvers<void>()
    app.store.meta('preferences', { ...app.store.settings, model: original })
    const last = app.post(undefined, {}, AbortSignal.timeout(10000))
    await waitForStart(last)
    const closing = app.close()
    assert.equal((await last).status, 503)
    await cancelled.promise
    await closing
  },
)
