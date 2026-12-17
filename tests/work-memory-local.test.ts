import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { mainId, type Preferences } from '../shared/app.ts'
import type { Connector, SourceItem } from '../shared/connectors.ts'
import { chatMemoryActive, defaultWorkOptions, type WorkMemoryChange } from '../shared/memory.ts'
import { DEFAULT_MODEL, type ModelConfig, type ModelRequest } from '../shared/providers.ts'
import { enqueue } from '../server/intent.ts'
import { chatMemoryPrompt, decideChatMemory, listChatMemory } from '../server/memory/index.ts'
import {
  changeWorkMemory,
  workAttention,
  workBriefPolicy,
  workMemoryState,
  workMemoryTurn,
} from '../server/memory/work.ts'
import { availableFacts } from '../server/memory/work-store.ts'
import { streamModel } from '../server/providers/index.ts'
import { localEndpoint } from '../server/providers/local.ts'
import { Store } from '../server/store.ts'
import { addChannel, appFixture, folder, idle, workspace } from './harness.ts'

const endpoint = 'http://127.0.0.1:8231/private-fixture/v1'
const other = 'http://127.0.0.1:8231/other-fixture/v1'
const qwen: ModelConfig = { provider: 'openai', model: 'fixture/Qwen3.5-4B' }
const signal = () => new AbortController().signal
const privateData = /private-fixture|other-fixture|only-fixture-key/

test.beforeEach(() => {
  // Test files run in isolated processes. No real provider or credential is used.
  process.env.OPENDAWN_OPENAI_BASE_URL = endpoint
  process.env.OPENDAWN_OPENAI_API_KEY = 'only-fixture-key'
  process.env.OPENDAWN_OLLAMA_URL = 'http://127.0.0.1:8232'
  process.env.OPENDAWN_LOCAL_ONLY = '1'
})

function settings(s: Store, change: Partial<Preferences>) {
  s.meta('preferences', { ...s.settings, ...change })
}
function change(s: Store, input: WorkMemoryChange) {
  return changeWorkMemory(s, { ...input, version: workMemoryState(s).version })
}
function access(s: Store, option: 'recall' | 'briefs' | 'suggest', value = true) {
  return change(s, { action: 'access', option, value })
}
function trust(s: Store, value = true) {
  const local = workMemoryState(s).local
  assert.ok(local)
  return change(s, { action: 'trust', target: local.fingerprint, value })
}
function enable(s: Store) {
  settings(s, { model: qwen })
  trust(s)
  access(s, 'recall')
  access(s, 'briefs')
}
function send(s: Store, text: string, channel = mainId) {
  return enqueue(s, { channel, text }, { desktopChat: true })
}
function job(s: Store, text = 'What about Northstar?', channel = mainId) {
  const message = send(s, text, channel)
  const j = s.jobForMessage(message.id)
  assert.ok(j, message.text)
  return j
}
function fakeServer(t: TestContext, respond?: (url: string, body?: string) => Response | undefined) {
  const calls: { url: string; body?: string; redirect?: string }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = typeof init.body === 'string' ? init.body : undefined
    calls.push({ url, body, redirect: init.redirect })
    const custom = respond?.(url, body)
    if (custom) return custom
    if (url.endsWith('/models')) return Response.json({ data: [{ id: qwen.model }] })
    return new Response('data: {"choices":[{"delta":{"content":"Synthetic reply"},"finish_reason":"stop"}]}\n\n')
  })
  return calls
}

test('local Qwen needs trust plus separate switches for instructions, ranking and isolated recall', async (t) => {
  const s = workspace(t)
  const calls = fakeServer(t)
  settings(s, { model: qwen })
  const initial = workMemoryState(s)
  assert.equal(initial.local?.model, qwen.model)
  assert.equal(initial.local?.origin, 'http://127.0.0.1:8231')
  assert.equal(initial.local?.trusted, false)
  assert.match(initial.local!.fingerprint, /^[a-f0-9]{64}$/)
  assert.doesNotMatch(JSON.stringify(initial), privateData)
  assert.deepEqual(initial.options, defaultWorkOptions)
  assert.throws(() => access(s, 'recall'), /model/)
  assert.throws(() => access(s, 'briefs'), /model/)
  assert.throws(() => change(s, { action: 'trust', target: '0'.repeat(64), value: true }), /changed/)
  assert.match(send(s, 'Remember client Northstar: Renewal in May.').text, /paused/)
  assert.match(send(s, 'Keep an eye on this client.').text, /turn on Work priorities/)
  send(s, 'Stop flagging receipts.')
  send(s, 'Remember client Northstar: PRIVATE-CHANNEL.', addChannel(s).id)
  assert.equal(job(s).chatMemory, undefined)
  assert.equal(workAttention(s, mainId, 'Northstar'), 'normal')
  assert.deepEqual(trust(s).options, defaultWorkOptions)
  assert.equal(job(s).chatMemory, undefined)
  assert.equal(workAttention(s, mainId, 'Northstar'), 'normal')
  assert.doesNotMatch(
    JSON.stringify(s.getMeta('workMemoryLocal', null)),
    /http:|Qwen|private-fixture|only-fixture-key/,
  )
  access(s, 'briefs')
  const policy = workBriefPolicy(s, mainId, qwen)
  assert.deepEqual(
    policy.rank(['Other', 'Your receipt', 'Northstar'], (i) => i),
    ['Northstar', 'Other'],
  )
  assert.equal(policy.interrupt('Your receipt', { changed: true, urgent: true }), false)
  assert.equal(policy.interrupt('Northstar', { changed: true, urgent: false, kind: 'decision' }), true)
  assert.equal(workAttention(s, mainId, 'Northstar', DEFAULT_MODEL), 'normal')
  assert.equal(workAttention(s, mainId, 'Northstar', { ...qwen, model: 'different' }), 'normal')
  assert.equal(job(s).chatMemory, undefined)
  access(s, 'recall')
  assert.throws(() => access(s, 'suggest'), /generation/)
  assert.equal(job(s, 'Our project is Atlas.').chatMemory, undefined)
  const j = job(s)
  assert.ok(j.chatMemory?.[0].startsWith('work:recall:'))
  assert.equal(chatMemoryPrompt(s, j), '')
  assert.equal(calls.length, 0)
  const requests: ModelRequest[] = []
  const result = await workMemoryTurn(
    s,
    j,
    async function* (request) {
      requests.push(request)
      yield* streamModel(request)
    },
    signal(),
  )
  assert.equal(result?.text, 'Synthetic reply')
  assert.equal(result?.memoryControl, true)
  assert.equal(requests[0].localEndpoint?.fingerprint, initial.local!.fingerprint)
  assert.doesNotMatch(JSON.stringify([requests, j, result]), privateData)
  assert.deepEqual(
    calls.map((c) => c.url),
    [endpoint + '/models', endpoint + '/chat/completions'],
  )
  assert.ok(calls.every((c) => c.redirect === 'error'))
  assert.equal(calls[0].body, undefined)
  const body = JSON.parse(calls[1].body!)
  assert.equal(body.model, qwen.model)
  assert.equal(body.tools, undefined)
  assert.equal(body.messages.length, 2)
  assert.match(body.messages[1].content, /Northstar.*Renewal in May/)
  assert.doesNotMatch(
    calls[1].body!,
    /PRIVATE-CHANNEL|receipts|private-fixture|only-fixture-key|fingerprint|localEndpoint/,
  )
  assert.deepEqual(trust(s, false).options, defaultWorkOptions)
  assert.equal(policy.attention('Northstar'), 'normal')
  assert.equal(job(s).chatMemory, undefined)
  assert.deepEqual(trust(s).options, defaultWorkOptions)
})

test('named loopback trust leaves Ollama writing preferences, generated work and options separate', async (t) => {
  const s = workspace(t)
  assert.deepEqual(s.settings.model, DEFAULT_MODEL)
  assert.equal(workMemoryState(s).local, undefined)
  assert.deepEqual(workMemoryState(s).options, defaultWorkOptions)
  settings(s, { generateMemory: true })
  access(s, 'recall')
  access(s, 'briefs')
  access(s, 'suggest')
  send(s, 'I prefer concise answers.')
  decideChatMemory(s, { action: 'approve', source: listChatMemory(s)[0].source })
  const original = workMemoryState(s).options
  const statement = 'Northstar is our client.'
  const classification = await workMemoryTurn(
    s,
    job(s, statement),
    async function* () {
      yield JSON.stringify({ name: 'Northstar', kind: 'client', quote: statement })
    },
    signal(),
  )
  assert.match(classification?.text || '', /suggested/)
  change(s, { action: 'approve', id: workMemoryState(s).items[0].id })
  send(s, 'Prioritize client Northstar.')
  assert.equal(workAttention(s, mainId, 'Northstar'), 'prioritize')
  assert.match(chatMemoryPrompt(s, job(s, 'Tell me something.')), /concise/)
  settings(s, { model: qwen })
  assert.deepEqual(workMemoryState(s).options, defaultWorkOptions)
  assert.deepEqual(trust(s).options, defaultWorkOptions)
  access(s, 'recall')
  access(s, 'briefs')
  assert.equal(chatMemoryActive(s.settings), false)
  assert.equal(listChatMemory(s).length, 1)
  assert.equal(job(s, 'I prefer detailed answers.').chatMemory, undefined)
  assert.equal(job(s, 'Our client is Orchard.').chatMemory, undefined)
  assert.equal(job(s).chatMemory, undefined)
  assert.equal(chatMemoryPrompt(s, job(s, 'Tell me something.')), '')
  assert.deepEqual(availableFacts(s, mainId), [])
  assert.equal(workAttention(s, mainId, 'Northstar'), 'normal')
  assert.throws(() => access(s, 'suggest'), /generation/)
  settings(s, { model: DEFAULT_MODEL })
  assert.deepEqual(workMemoryState(s).options, original)
  assert.ok(job(s).chatMemory?.some((v) => v.startsWith('work:recall:')))
  assert.equal(workAttention(s, mainId, 'Northstar'), 'prioritize')
  assert.match(chatMemoryPrompt(s, job(s, 'Tell me something.')), /concise/)
  settings(s, { model: qwen })
  assert.equal(workMemoryState(s).local?.trusted, false)
  assert.deepEqual(workMemoryState(s).options, defaultWorkOptions)
})

test('only named loopback models can be trusted and stale confirmations cannot approve a new endpoint', (t) => {
  const s = workspace(t)
  const calls = fakeServer(t)
  settings(s, { model: qwen })
  const first = workMemoryState(s)
  const stale = { action: 'trust', version: first.version, target: first.local!.fingerprint, value: true }
  assert.throws(() => changeWorkMemory(s, { ...stale, origin: 'https://example.invalid' }))
  process.env.OPENDAWN_OPENAI_BASE_URL = 'http://localhost:8231/private-fixture/v1/'
  assert.deepEqual(workMemoryState(s), first)
  process.env.OPENDAWN_OPENAI_BASE_URL = other
  assert.equal(workMemoryState(s).local?.origin, first.local!.origin)
  assert.notEqual(workMemoryState(s).local?.fingerprint, first.local!.fingerprint)
  assert.throws(() => changeWorkMemory(s, stale), /changed/)
  assert.throws(() => changeWorkMemory(s, { ...stale, version: workMemoryState(s).version }), /changed/)
  for (const url of [
    'https://example.invalid/v1',
    'http://127.0.0.1.example.invalid/v1',
    'http://private-fixture@127.0.0.1/v1',
    'http://localhost:8231/v1?key=only-fixture-key',
    'http://127.0.0.1/v1#private-fixture',
    'file:///private-fixture',
    'not a URL',
  ]) {
    process.env.OPENDAWN_OPENAI_BASE_URL = url
    const state = workMemoryState(s)
    assert.equal(state.local, undefined)
    assert.doesNotMatch(JSON.stringify(state), privateData)
    assert.throws(() => changeWorkMemory(s, { ...stale, version: state.version }), /changed/)
    assert.throws(
      () => localEndpoint('openai', qwen.model),
      /^ModelError: Use a loopback URL|^Error: Use a loopback URL/,
    )
  }
  process.env.OPENDAWN_OPENAI_BASE_URL = 'http://[::1]:1234/v1'
  assert.equal(workMemoryState(s).local?.origin, 'http://[::1]:1234')
  for (const model of ['', ' ', 'qwen:cloud', 'remote/qwen', 'hosted-qwen', '--model', '../fixture']) {
    settings(s, { model: { ...qwen, model } })
    assert.equal(workMemoryState(s).local, undefined)
    assert.throws(() => access(s, 'briefs'), /model/)
  }
  for (const provider of ['codex', 'claude'] as const) {
    settings(s, { model: { provider, model: qwen.model } })
    assert.equal(workMemoryState(s).local, undefined)
    assert.throws(() => access(s, 'recall'), /model/)
  }
  settings(s, { model: qwen, history: false })
  assert.throws(() => trust(s), /changed/)
  settings(s, { history: true, memory: false })
  assert.throws(() => trust(s), /changed/)
  assert.equal(calls.length, 0)
})

test('changing model, provider, host, path or privacy prerequisites revokes queued and compiled access', async (t) => {
  const s = workspace(t)
  const calls = fakeServer(t)
  send(s, 'Keep an eye on client Northstar.')
  for (const update of ['model', 'provider', 'history', 'memory', 'origin', 'path', 'invalid', 'remove']) {
    enable(s)
    const next = job(s)
    const policy = workBriefPolicy(s, mainId, qwen)
    assert.equal(policy.attention('Northstar'), 'prioritize')
    const initial = workMemoryState(s)
    const grant = s.getMeta('workMemoryLocal', null)
    settings(s, { theme: 'dark' })
    assert.deepEqual(s.getMeta('workMemoryLocal', null), grant)
    if (update === 'model') settings(s, { model: { ...qwen, model: 'fixture/Qwen3.5-8B' } })
    if (update === 'provider') settings(s, { model: { provider: 'codex', model: qwen.model } })
    if (update === 'history' || update === 'memory') settings(s, { [update]: false })
    if (update === 'origin') process.env.OPENDAWN_OPENAI_BASE_URL = 'http://127.0.0.1:8233/v1'
    if (update === 'path') process.env.OPENDAWN_OPENAI_BASE_URL = other
    if (update === 'invalid') process.env.OPENDAWN_OPENAI_BASE_URL = 'https://example.invalid'
    if (update === 'remove') trust(s, false)
    if (update === 'path')
      assert.throws(
        () => changeWorkMemory(s, { action: 'access', option: 'briefs', value: true, version: initial.version }),
        /changed/,
      )
    assert.equal(policy.attention('Northstar'), 'normal', update)
    assert.equal(s.getMeta('workMemoryLocal', null), null)
    process.env.OPENDAWN_OPENAI_BASE_URL = endpoint
    assert.equal(policy.attention('Northstar'), 'normal', update)
    settings(s, { model: qwen, history: true, memory: true })
    assert.deepEqual(workMemoryState(s).options, defaultWorkOptions)
    assert.equal(workMemoryState(s).local?.trusted, false)
    enable(s)
    // Re-granting the same endpoint never revives a previously queued turn.
    assert.match((await workMemoryTurn(s, next, streamModel, signal()))?.text || '', /changed/)
    trust(s, false)
  }
  assert.equal(calls.length, 0)
})

test('restart preserves the exact target only, even when the app reopens before Settings is visited', (t) => {
  const dir = folder(t)
  let s = new Store(dir)
  try {
    enable(s)
    send(s, 'Keep an eye on client Northstar.')
    const before = workMemoryState(s)
    s.close()
    s = new Store(dir)
    assert.deepEqual(workMemoryState(s), before)
    s.close()
    process.env.OPENDAWN_OPENAI_BASE_URL = other
    s = new Store(dir)
    s.close()
    process.env.OPENDAWN_OPENAI_BASE_URL = endpoint
    s = new Store(dir)
    assert.equal(workMemoryState(s).local?.trusted, false)
    assert.equal(workAttention(s, mainId, 'Northstar'), 'normal')
    assert.deepEqual(workMemoryState(s).items, before.items)
    enable(s)
    s.reset()
    assert.equal(s.getMeta('workMemoryLocal', null), null)
    assert.deepEqual(workMemoryState(s).items, [])
  } finally {
    s.close()
  }
})

test('a new endpoint, model or revoked grant during catalog discovery prevents any work prompt', async (t) => {
  const s = workspace(t)
  send(s, 'Remember client Northstar: PRIVATE-IN-PROMPT.')
  let update = ''
  const calls = fakeServer(t, (url) => {
    if (!url.endsWith('/models')) return
    if (update === 'path') process.env.OPENDAWN_OPENAI_BASE_URL = other
    if (update === 'model') settings(s, { model: { ...qwen, model: 'fixture/Qwen3.5-8B' } })
    if (update === 'access') trust(s, false)
    if (update === 'suspend') access(s, 'recall', false)
    if (update === 'remote')
      return Response.json({ data: [{ id: qwen.model, remote_host: 'https://example.invalid' }] })
  })
  for (update of ['path', 'model', 'access', 'suspend', 'remote']) {
    process.env.OPENDAWN_OPENAI_BASE_URL = endpoint
    settings(s, { model: qwen })
    if (workMemoryState(s).local?.trusted) trust(s, false)
    enable(s)
    const j = job(s)
    const result = await workMemoryTurn(s, j, streamModel, signal())
    assert.equal(result?.memoryControl, true)
    assert.doesNotMatch(JSON.stringify(result), /Synthetic reply|PRIVATE-IN-PROMPT|other-fixture|private-fixture/)
    assert.ok(
      calls.every((c) => c.url === endpoint + '/models' && !c.body),
      update,
    )
    if (update === 'path') assert.equal(s.getMeta('workMemoryLocal', null), null)
  }
  assert.equal(calls.length, 5)
})

test('an endpoint switch during Qwen fallback or streaming cannot replay a prompt or publish stale text', async (t) => {
  const s = workspace(t)
  send(s, 'Remember client Northstar: Renewal in May.')
  let fallback = true
  const calls = fakeServer(t, (url) => {
    if (!url.endsWith('/chat/completions')) return
    process.env.OPENDAWN_OPENAI_BASE_URL = other
    if (fallback) return new Response('unsupported chat_template_kwargs', { status: 400 })
  })
  for (fallback of [true, false]) {
    process.env.OPENDAWN_OPENAI_BASE_URL = endpoint
    enable(s)
    const j = job(s)
    const result = await workMemoryTurn(s, j, streamModel, signal())
    assert.match(result?.text || '', /changed/)
    assert.doesNotMatch(JSON.stringify(result), /Synthetic reply|Renewal|other-fixture|private-fixture/)
    assert.equal(s.getMeta('workMemoryLocal', null), null)
  }
  assert.ok(calls.every((c) => c.url.startsWith(endpoint + '/')))
  assert.equal(calls.filter((c) => c.body).length, 2)
})

test('the adapter checks both parts of a pin before making requests and keeps ordinary Ollama defaults', async (t) => {
  const calls = fakeServer(t, (url) => {
    if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: DEFAULT_MODEL.model }] })
    if (url.endsWith('/api/show')) return Response.json({ capabilities: ['completion'] })
    if (url.endsWith('/api/chat')) return Response.json({ message: { content: 'Ollama reply' }, done: true })
  })
  const run = async (config: ModelConfig, pin?: string) => {
    const response = streamModel({
      config,
      system: 'Fixture',
      messages: [{ role: 'user', content: 'Synthetic question' }],
      ...(pin && { localEndpoint: { fingerprint: pin } }),
    })
    const tokens = []
    for await (const token of response) tokens.push(token)
    return tokens
  }
  const pin = localEndpoint('openai', qwen.model).fingerprint
  await assert.rejects(run({ ...qwen, model: 'another' }, pin), /trusted local endpoint or model changed/)
  await assert.rejects(run(DEFAULT_MODEL, pin), /trusted local endpoint or model changed/)
  for (const provider of ['codex', 'claude'] as const)
    await assert.rejects(run({ provider, model: '' }, pin), /only use the trusted local model/)
  process.env.OPENDAWN_OPENAI_BASE_URL = other
  await assert.rejects(run(qwen, pin), /trusted local endpoint or model changed/)
  assert.equal(calls.length, 0)
  assert.deepEqual(await run({ provider: 'ollama', model: '' }), ['Ollama reply'])
  assert.deepEqual(await run(DEFAULT_MODEL, localEndpoint('ollama', DEFAULT_MODEL.model).fingerprint), [
    'Ollama reply',
  ])
  assert.deepEqual(
    calls.filter((c) => c.url.endsWith('/api/chat')).map((c) => JSON.parse(c.body!).model),
    [DEFAULT_MODEL.model, DEFAULT_MODEL.model],
  )
  assert.deepEqual(await run(qwen), ['Synthetic reply'])
  assert.ok(calls.at(-1)!.url.startsWith(other))
})

test('desktop worker uses trusted Qwen before tool routing and consumes the ticket exactly once', async (t) => {
  const app = await appFixture(t, streamModel)
  const { store: s, worker } = app
  const calls = fakeServer(t)
  enable(s)
  send(s, 'Remember client Northstar: Annual renewal in May.')
  const j = job(s)
  worker.kick()
  await idle(s)
  const reply = s.need('messages', j.output)
  assert.equal(reply.status, 'done', reply.error)
  assert.equal(reply.text, 'Synthetic reply')
  assert.equal(reply.memoryControl, true)
  assert.equal(reply.link?.type, 'memory')
  assert.equal(s.need('messages', j.input!).memoryControl, true)
  assert.equal(app.calls.length, 1)
  assert.equal(app.calls[0].tools, undefined)
  assert.equal(app.calls[0].localEndpoint?.fingerprint, workMemoryState(s).local?.fingerprint)
  assert.match(calls[1].body!, /Annual renewal in May/)
  assert.equal(s.need('jobs', j.id).chatMemory, undefined)
  assert.equal(app.calls[0].localEndpoint?.allowed?.(), false)
  assert.match((await workMemoryTurn(s, j, streamModel, signal()))?.text || '', /changed/)
  assert.equal(calls.length, 2)
})

test('a scheduled check-in promotes a new client decision once and keeps receipts out of the daily brief', async (t) => {
  const now = Date.parse('2026-12-17T09:20:00+11:00')
  t.mock.timers.enable({ apis: ['Date'], now })
  const account: Connector = {
    id: 'synthetic-mail',
    name: 'Mail',
    createdAt: '2026-01-01',
    kind: 'google',
    sources: ['mail'],
    google: { services: ['gmail'] },
    actions: [],
  }
  const rows: SourceItem[] = [
    ['ordinary', 'Seating plan', 'Please choose the seating arrangement.'],
    ['receipt', 'Your receipt', 'Please review this receipt immediately.'],
    ['client', 'Northstar finish', 'Which of the two finishes do you prefer?'],
  ].map(([id, title, snippet]) => ({
    id,
    title,
    snippet,
    source: 'Synthetic mail',
    connectorId: account.id,
    kind: 'mail',
    threadId: id,
    from: 'Fixture <fixture@example.test>',
    date: new Date(now).toISOString(),
  }))
  const {
    store: s,
    worker: w,
    calls,
  } = await appFixture(t, async function* (request) {
    const { records } = JSON.parse(request.messages[0].content) as {
      records: { id: number; title: string; text: string }[]
    }
    yield JSON.stringify({
      actions: records.map((r) => ({
        refs: [r.id],
        kind: 'decision',
        title: r.title,
        quote: r.text,
        due: '',
        priority: r.title === 'Your receipt' ? 'now' : 'later',
      })),
    })
  })
  w.kit.list = () => [account]
  w.kit.recent = async (options) => ({
    items: rows.filter((i) => i.kind === options?.kind),
    errors: [],
    truncated: false,
  })
  w.kit.detail = async (id) => rows.find((i) => i.id === id)!
  enable(s)
  send(s, 'Remember client Northstar: PRIVATE-WORK-CONTEXT.')
  send(s, 'Keep an eye on this client.')
  send(s, 'Stop flagging receipts.')
  const run = async (kind: 'checkin' | 'brief') => {
    const message = w.runRoutine(s.need('routines', kind), false)!
    w.kick()
    await idle(s)
    const result = s.need('messages', message.id)
    assert.equal(result.status, 'done', result.error)
    return result
  }
  const first = await run('checkin')
  assert.equal(first.internal, false)
  assert.deepEqual(
    first.brief?.items.map((i) => i.title),
    ['Northstar finish'],
  )
  assert.deepEqual(
    first.sources?.map((i) => i.id),
    ['client'],
  )
  assert.ok((await run('checkin')).internal)
  const daily = await run('brief')
  assert.deepEqual(
    daily.brief?.items.map((i) => i.title),
    ['Northstar finish', 'Seating plan'],
  )
  assert.deepEqual(
    daily.sources?.map((i) => i.id),
    ['client', 'ordinary'],
  )
  assert.equal(calls.length, 1)
  assert.doesNotMatch(JSON.stringify(calls), /PRIVATE-WORK-CONTEXT|private-fixture|Keep an eye|Stop flagging/)
  assert.equal(s.all('approvals').length, 0)
  const recent = w.kit.recent
  w.kit.recent = async () => ({ items: [], errors: [], truncated: false })
  const saved = await run('brief')
  assert.deepEqual(
    saved.brief?.earlier?.map(({ id }) => s.need('tasks', id).title),
    ['Northstar finish', 'Seating plan'],
  )
  assert.ok((await run('checkin')).internal)
  w.kit.recent = recent
  access(s, 'briefs', false)
  const normal = await run('brief')
  assert.equal(normal.brief?.items[0].title, 'Your receipt')
  assert.equal(calls.length, 1)
})
