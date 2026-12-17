import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createECDH, randomBytes, randomUUID } from 'node:crypto'
import PostalMime from 'postal-mime'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { Access, registration, setup } from '../server/companion/access.ts'
import { enqueue, newTask } from '../server/intent.ts'
import type {
  PhoneCode,
  PhoneSettings,
  PhoneDevice,
  PhoneFeed,
  PhoneReview,
  DesktopMailReview,
  PhoneMailReview,
} from '../shared/companion.ts'
import { sampleDraft, sampleGoal, sampleMail, sampleReport, selection } from './companion-fixture.ts'
import { decide, prepare } from '../server/reviews.ts'
import { entity } from '../server/store.ts'
import { writeArtifact } from '../server/files.ts'
import { mainId } from '../shared/app.ts'
import type { ModelRequest } from '../shared/providers.ts'
import { addChannel, idle } from './harness.ts'
import { grant, privateOrigin, reserve, startPhone, throughProxy } from './companion-fixture.ts'

type App = Awaited<ReturnType<typeof startPhone>>
const action = (type = 'ask', text = 'What is the plan?', channel = mainId) => ({
  type,
  text,
  channel,
  request: randomUUID(),
})

async function fixture(t: TestContext, options?: Parameters<typeof startPhone>[1]) {
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-phone-'))
  const app = await startPhone(dir, options)
  t.after(async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { ...app, dir }
}
async function json<T = PhoneSettings>(response: Promise<Response>, status = 200): Promise<T> {
  const reply = await response,
    body = await reply.text()
  assert.equal(reply.status, status, body)
  return JSON.parse(body) as T
}
async function send<T extends object>(app: App, path: string, body: unknown, expected = 200): Promise<T> {
  const result = await throughProxy(app.port, '/api/' + path, JSON.stringify(body))
  const text = result.bytes.toString()
  assert.equal(result.status, expected, text)
  assert.match(result.headers['cache-control'], /no-store/)
  assert.equal(result.headers['set-cookie'], undefined)
  return JSON.parse(text) as T
}
async function createKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
  const key = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64url')
  assert.equal(pair.privateKey.extractable, false)
  return { key, privateKey: pair.privateKey }
}
async function pair(app: App, id: string, name = 'My phone') {
  const { code } = await json<PhoneCode>(app.owner('/issue', { id }))
  const { key, privateKey } = await createKeys()
  const registration = { name, key, code }
  const { id: device } = await send<PhoneDevice>(app, 'pair', registration)
  const packet = async (body: unknown, target = app, userOrigin = privateOrigin) => {
    const { nonce } = await send<{ nonce: string }>(target, 'challenge', { device })
    const payload = JSON.stringify(body)
    const bytes = Buffer.from(JSON.stringify(['opendawn-phone-v1', userOrigin, device, nonce, payload]))
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, bytes)
    return { nonce, payload, device, proof: Buffer.from(signature).toString('base64url') }
  }
  const call = async <T extends object = PhoneFeed>(body: unknown, status = 200, target = app) =>
    send<T>(target, 'request', await packet(body, target), status)
  return { device, packet, registration, call }
}

test('phone access starts off and only the owner can grant an active channel on an exact private host', async (t) => {
  const app = await fixture(t)
  const off = await json(app.owner())
  assert.deepEqual(off, { port: app.port, devices: [], listening: false })
  await assert.rejects(throughProxy(app.port, '/'))
  const session = addChannel(app.store, 'session'),
    group = addChannel(app.store, 'group')
  const archived = addChannel(app.store)
  app.store.patch('channels', archived.id, { archived: true })
  for (const bad of [
    'https://example.com',
    'http://desk.a.ts.net',
    'https://desk.a.ts.net:443/path',
    'https://desk.a.ts.net.attacker.test',
    'https://evil@desk.a.ts.net',
    'https://desk.a.ts.net/?token=value',
    'https://127.0.0.1:4427',
    'https://desk.b.ts.net#data',
  ]) {
    await json(app.owner('/enable', { ...grant, origin: bad }), 400)
  }
  for (const channels of [[], [session.id], [group.id], [archived.id], [mainId, mainId]]) {
    const response = await app.owner('/enable', { ...grant, channels })
    assert.equal(response.ok, false)
    assert.equal(registration(app.store), undefined)
  }
  for (const headers of [
    { 'X-OpenDawn-Workspace': '' },
    { 'X-OpenDawn': '0' },
    { 'Tailscale-User-Login': 'someone' },
    { 'X-Forwarded-For': '100.99.1.1' },
    { Origin: 'https://different.test' },
    { Origin: '' },
  ] as Record<string, string>[]) {
    assert.ok([403, 409].includes((await app.owner('/enable', grant, headers)).status))
  }
  await json(app.owner('/enable', { ...grant, confirm: false }), 400)
  await json(app.owner('/enable', { ...grant, model: 'other' }), 409)
  assert.equal(registration(app.store), undefined)
  const connected = await json(app.owner('/enable', grant))
  assert.equal(connected.listening, true)
  assert.equal(connected.access?.origin, privateOrigin)
  await json(app.owner('/enable', grant), 409)
  await json(app.owner('/disable', { id: randomUUID() }), 409)
  await json(app.owner('/disable', { id: connected.access!.id }))
  assert.equal(registration(app.store), undefined)
  await assert.rejects(throughProxy(app.port, '/'))
})

test('only Tailscale HTTPS Serve for the selected user can reach the companion shell and API', async (t) => {
  const app = await fixture(t)
  await json(app.owner('/enable', grant))
  const index = await throughProxy(app.port, '/')
  assert.equal(index.status, 200)
  assert.match(index.headers['content-security-policy'], /default-src 'none'/)
  assert.match(index.headers['content-security-policy'], /frame-ancestors 'none'/)
  assert.equal(index.headers['access-control-allow-origin'], undefined)
  assert.match(index.bytes.toString(), /Pair this phone/)
  assert.doesNotMatch(index.bytes.toString(), /opendawn-workspace|test-user@example|\.sqlite|interactive-widget=/)
  for (const path of [
    '/manifest.webmanifest',
    '/phone.js',
    '/permissions.js',
    '/notify.js',
    '/phone.css',
    '/opendawn-192.png',
    '/opendawn-512.png',
    '/opendawn-face.png',
  ]) {
    const file = await throughProxy(app.port, path, undefined, { 'x-forwarded-for': 'fd7a:115c:a1e0::34' })
    assert.equal(file.status, 200, path)
    assert.ok(file.bytes.length > 50)
  }
  for (const path of [
    '/api/state',
    '/api/export',
    '/api/companion',
    '/api/events',
    '/api/projects',
    '/api/messages',
    '/api/challenge',
    '/assets/',
    '/.env',
    '/../store.ts',
    '/phone.js?code=1234',
    '/?x=1',
    '/index.html',
  ]) {
    assert.equal((await throughProxy(app.port, path)).status, 404, path)
  }
  for (const overrides of [
    { host: '127.0.0.1:' + app.port },
    { 'x-forwarded-host': 'other.test' },
    { 'x-forwarded-proto': 'http' },
    { 'x-forwarded-proto': undefined },
    { 'x-forwarded-for': '192.168.0.1' },
    { 'x-forwarded-for': '100.128.0.0' },
    { 'x-forwarded-for': '100.64.0.1, 100.64.0.2' },
    { 'x-forwarded-for': '::1' },
    { 'x-forwarded-for': undefined },
    { 'tailscale-user-login': 'other@example.test' },
    { 'tailscale-user-login': undefined },
    { 'tailscale-funnel-request': '?1' },
    { tailscale_funnel_request: '?1' },
    { 'x-real-ip': '127.0.0.1' },
    { forwarded: 'for=127.0.0.1' },
    { origin: 'null' },
  ] as Record<string, string | undefined>[]) {
    assert.equal((await throughProxy(app.port, '/', undefined, overrides)).status, 403, JSON.stringify(overrides))
  }
  for (const headers of [
    { origin: undefined },
    { origin: 'https://other.test' },
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
    { 'x-opendawn-phone': undefined },
    { 'content-type': 'text/plain' },
  ] as Record<string, string | undefined>[]) {
    assert.equal((await throughProxy(app.port, '/api/challenge', '{}', headers)).status, 403)
  }
  assert.equal((await throughProxy(app.port, '/api/companion/enable', JSON.stringify(grant))).status, 404)
  assert.equal((await throughProxy(app.port, '/api/pair', 'x'.repeat(20_000))).status, 413)
})

test('one-use pairing, five guesses, expiry, key binding, revocation and signed-request replay checks', async (t) => {
  const app = await fixture(t)
  const { access } = await json(app.owner('/enable', grant))
  const id = access!.id
  const { key } = await createKeys()
  const first = await json<PhoneCode>(app.owner('/issue', { id }))
  assert.match(first.code, /^\d{8}$/)
  await json(app.owner('/cancel', { id: first.id }))
  await send(app, 'pair', { name: 'Phone', code: first.code, key }, 401)
  const again = await json<PhoneCode>(app.owner('/issue', { id }))
  for (let i = 0; i < 5; i++)
    await send(app, 'pair', { name: 'Phone', code: again.code === '99999999' ? '11111111' : '99999999', key }, 401)
  await send(app, 'pair', { name: 'Phone', code: again.code, key }, 401)
  assert.equal((await json(app.owner())).pending, undefined)
  const phone = await pair(app, id)
  await send(app, 'pair', phone.registration, 401)
  const publicInfo = await json(app.owner())
  assert.equal(publicInfo.devices.length, 1)
  assert.equal(publicInfo.pending, undefined)
  assert.equal(JSON.stringify(publicInfo).includes(phone.registration.key), false)
  const exported = await (await fetch(app.host + '/api/export')).text()
  assert.equal(exported.includes(phone.registration.key), false)
  assert.equal(exported.includes(grant.login), false)
  assert.equal(exported.includes(grant.origin), false)
  const request = await phone.packet({ type: 'feed' })
  await send(app, 'request', request)
  await send(app, 'request', request, 401)
  const packet = await phone.packet({ type: 'feed' })
  await send(app, 'request', { ...packet, payload: JSON.stringify(action()) }, 401)
  await send(app, 'request', packet, 401)
  await send(app, 'request', await phone.packet({ type: 'feed' }, app, 'https://wrong.test'), 401)
  for (const body of [
    { type: 'reset' },
    { type: 'save', ...{ confirm: true } },
    { ...action(), intent: 'goal' },
    { ...action(), task: randomUUID() },
    { type: 'feed', admin: true },
  ]) {
    await phone.call(body, 400)
  }
  const outstanding = await phone.packet({ type: 'feed' })
  await json(app.owner('/revoke', { id, device: phone.device }))
  await send(app, 'request', outstanding, 401)
  await send(app, 'challenge', { device: phone.device }, 401)
  const second = await pair(app, id)
  await second.call({ type: 'disconnect' })
  await send(app, 'challenge', { device: second.device }, 401)
  assert.equal((await json(app.owner())).devices.length, 0)
})

test('codes expire, new ones invalidate older ones and device access cannot survive reset', async (t) => {
  const app = await fixture(t)
  const keys = await createKeys()
  const access = new Access(app.store)
  access.enable(setup.parse(grant))
  const current = access.current!
  const one = access.issue(current.id)
  const two = access.issue(current.id)
  if (one.code !== two.code) assert.throws(() => access.pair({ name: 'Phone', code: one.code, key: keys.key }))
  const mock = t.mock.method(Date, 'now', () => two.expires + 1)
  assert.throws(() => access.pair({ name: 'Phone', code: two.code, key: keys.key }))
  mock.mock.restore()
  const code = access.issue(current.id)
  const device = access.pair({ name: 'Phone', code: code.code, key: keys.key })
  access.challenge(device.id)
  const clock = t.mock.method(Date, 'now', () => device.expires + 100)
  assert.throws(() => access.challenge(device.id))
  clock.mock.restore()
  app.store.reset()
  assert.equal(access.current, undefined)
  assert.throws(() => access.challenge(device.id))
})

test('phone device, challenge and write limits hold across retries and renewal', async (t) => {
  const app = await fixture(t)
  const { access } = await json(app.owner('/enable', grant))
  const devices = new Access(app.store)
  const records = []
  for (let i = 0; i < 5; i++) {
    const code = devices.issue(access!.id)
    const { key } = await createKeys()
    records.push(devices.pair({ name: 'Phone ' + i, code: code.code, key }))
  }
  assert.equal(devices.status(app.port, true).devices.length, 5)
  assert.throws(() => devices.issue(access!.id), /Remove a phone/)
  devices.remove(access!.id, records[0].id)
  const phone = await pair(app, access!.id)
  const expired = await phone.packet({ type: 'feed' })
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now + 46_000)
  await send(app, 'request', expired, 401)
  const saved = () => app.store.all('tasks').filter((task) => task.status === 'later').length
  const baseline = saved()
  const first = action('save', 'Only one copy')
  await phone.call(first)
  for (let i = 1; i < 10; i++) await phone.call(action('save', 'Independent ' + i))
  await phone.call(first)
  const final = action('save', 'Try after the limit')
  await phone.call(final, 429)
  assert.equal(saved(), baseline + 10)
  clock.mock.mockImplementation(() => now + 107_000)
  await phone.call(final)
  assert.equal(saved(), baseline + 11)
  clock.mock.restore()
})

test('phone feed limits messages, briefs and tasks to approved text without projects, tools, goals, raw errors or credentials', async (t) => {
  const app = await fixture(t)
  const s = app.store
  const privateChat = addChannel(s, 'channel', 'Unshared')
  const project = addChannel(s, 'session', 'Private project')
  const privateTask = newTask(s, { channel: privateChat.id, text: 'PRIVATE title' })
  const goal = newTask(s, { channel: mainId, text: 'PRIVATE goal title' })
  s.patch('tasks', goal.id, { goal: 'goal-id' })
  s.addMessage({ role: 'user', channel: project.id, text: 'PRIVATE project' })
  s.addMessage({ role: 'assistant', channel: privateChat.id, text: 'PRIVATE message' })
  for (const entry of [
    { internal: true },
    { memoryControl: true },
    { command: true },
    { approval: 'PRIVATE approval' },
    { toolResults: ['PRIVATE result'] },
    { projectReview: 'PRIVATE proposal' },
    { attachments: ['PRIVATE file'] },
    { task: privateTask.id },
    { task: goal.id },
    { link: { type: 'tasks' as const } },
    { goal: {} as never },
  ])
    s.addMessage({ channel: mainId, role: 'assistant', text: 'PRIVATE data', ...entry })
  s.addMessage({ channel: mainId, role: 'assistant', text: '', error: 'PRIVATE provider error', status: 'error' })
  s.addMessage({
    channel: mainId,
    role: 'assistant',
    text: 'Morning PRIVATE title',
    brief: {
      calendar: '10 am · Opening',
      items: [
        { title: 'Public', detail: 'Workshop moved' },
        { title: 'PRIVATE title', detail: 'PRIVATE detail', task: privateTask.id },
        { title: 'PRIVATE goal', detail: 'PRIVATE analysis', task: goal.id },
      ],
    },
    sourceWarning: 'PRIVATE path',
    sources: [{ id: 'PRIVATE id', snippet: 'PRIVATE snippet' } as never],
  })
  const room = addChannel(s, 'channel', 'Other')
  s.addMessage({ channel: room.id, role: 'assistant', text: 'Other room' })
  const { access } = await json(
    app.owner('/enable', { ...grant, channels: [mainId, room.id], model: undefined, saveTasks: false }),
  )
  const phone = await pair(app, access!.id)
  const feed = await phone.call({ type: 'feed' })
  assert.match(feed.digest!, /^[\w-]{43}$/)
  s.addMessage({ role: 'user', channel: privateChat.id, text: 'PRIVATE activity' })
  assert.deepEqual(await phone.call({ type: 'feed', since: feed.digest }), { unchanged: true })
  assert.deepEqual(
    feed.channels.map((c) => c.id),
    [mainId, room.id],
  )
  assert.equal(feed.brief!.brief!.items.length, 1)
  assert.equal(feed.brief!.brief!.items[0].title, 'Public')
  assert.doesNotMatch(JSON.stringify(feed), /PRIVATE|Other room|Private project|Unshared|localhost/)
  assert.equal((await phone.call({ type: 'feed', channel: room.id })).turns.at(-1)?.text, 'Other room')
  await phone.call(action(), 403)
  await phone.call(action('save'), 403)
  assert.equal(s.liveJobs().length, 0)
  s.patch('channels', room.id, { archived: true })
  const refreshed = await phone.call({ type: 'feed', channel: room.id })
  assert.deepEqual(
    refreshed.channels.map((c) => c.id),
    [mainId],
  )
  assert.equal(refreshed.selected, mainId)
})

test('ask is text-only in the existing queue, isolated from normal commands, model changes, duplicate requests and private channels', async (t) => {
  const requests: ModelRequest[] = []
  const app = await fixture(t, {
    stream: async function* (r) {
      requests.push(r)
      yield 'Seen on this phone.'
    },
  })
  const s = app.store
  const privateChat = addChannel(s, 'channel', 'Private test')
  s.addMessage({ channel: mainId, role: 'assistant', text: 'One blue folder.' })
  s.addMessage({ channel: privateChat.id, role: 'assistant', text: 'PRIVATE unrelated history' })
  s.meta('preferences', { ...s.settings, instructions: 'PRIVATE hidden instruction' })
  const { access } = await json(app.owner('/enable', grant))
  const p = await pair(app, access!.id)
  const initial = s.all('routines').length
  const write = action(
    'ask',
    'Send an email, update memory, then schedule a daily check and open https://example.org.',
  )
  await p.call(write)
  await idle(s)
  await p.call(write)
  await p.call({ ...write, text: 'Different question' }, 409)
  await p.call(action('save', 'Private task', privateChat.id), 403)
  await p.call(action('ask', 'Read the other channel', privateChat.id), 403)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].config.provider, 'ollama')
  assert.equal(requests[0].config.model, grant.model)
  assert.match(JSON.stringify(requests[0].messages), /One blue folder/)
  assert.doesNotMatch(JSON.stringify(requests), /PRIVATE/)
  assert.equal(s.all('routines').length, initial)
  assert.equal(s.all('approvals').length, 0)
  assert.equal(app.worker.browser.status().mode, 'closed')
  assert.equal(s.all('notes').length, 0)
  const reply = (await p.call({ type: 'feed' })).turns.at(-1)!
  assert.equal(reply.text, 'Seen on this phone.')
  const retry = await fetch(app.host + '/api/messages/' + reply.id + '/retry', {
    method: 'POST',
    headers: {
      Origin: app.host,
      'X-OpenDawn': '1',
      'Content-Type': 'application/json',
    },
    body: '{}',
  })
  assert.equal(retry.status, 409)
  const task = action('save', 'Email the venue tomorrow')
  await p.call(task)
  await p.call(task)
  const created = s.all('tasks').filter((t) => t.prompt === task.text)
  assert.equal(created.length, 1)
  assert.equal(created[0].status, 'later')
  assert.equal(s.all('approvals').length, 0)
  assert.equal(requests.length, 1)
  for (const model of [
    { provider: 'claude', model: '' },
    { provider: 'ollama', model: 'other' },
  ]) {
    s.meta('preferences', { ...s.settings, model })
    await p.call(action(), 403)
    assert.equal((await p.call({ type: 'feed' })).model, undefined)
  }
  assert.equal(requests.length, 1)
})

test('one phone cannot cancel another phone’s work and owner revocation aborts the exact job', async (t) => {
  const app = await fixture(t, {
    stream: async function* (r) {
      yield 'Starting'
      await wait(30000, undefined, { signal: r.signal })
      yield 'Late text'
    },
  })
  const { access } = await json(app.owner('/enable', grant))
  const first = await pair(app, access!.id)
  const second = await pair(app, access!.id, 'Second')
  await first.call(action())
  await first.call(action(), 409)
  const running = app.store.liveJobs()[0]
  assert.ok(running.phone)
  await second.call({ type: 'stop', output: running.output }, 409)
  assert.equal(app.store.liveJobs().length, 1)
  await json(app.owner('/revoke', { id: access!.id, device: first.device }))
  assert.equal(app.store.need('jobs', running.id).state, 'stopped')
  assert.equal(app.store.liveJobs().length, 0)
  await second.call(action())
  const next = app.store.liveJobs()[0]
  await second.call({ type: 'stop', output: next.output })
  assert.equal(app.store.need('jobs', next.id).state, 'stopped')
  assert.doesNotMatch(JSON.stringify((await second.call({ type: 'feed' })).turns), /Late text/)
})

test('enabled access survives restart, stale signatures do not, and a port collision leaves desktop available', async (t) => {
  const app = await fixture(t)
  const { access } = await json(app.owner('/enable', grant))
  const phone = await pair(app, access!.id)
  const stale = await phone.packet({ type: 'feed' })
  await app.close()
  const busy = await reserve()
  try {
    const blocked = await startPhone(app.dir, { port: busy.port })
    try {
      assert.equal((await json(blocked.owner())).listening, false)
      assert.equal((await fetch(blocked.host + '/api/health')).status, 200)
      await json(blocked.owner('/issue', { id: access!.id }), 409)
    } finally {
      await blocked.close()
    }
  } finally {
    await busy.release()
  }
  const resumed = await startPhone(app.dir)
  try {
    assert.equal((await json(resumed.owner())).listening, true)
    await send(resumed, 'request', stale, 401)
    assert.equal((await phone.call({ type: 'feed' }, 200, resumed)).selected, mainId)
    resumed.store.reset()
    const response = await throughProxy(resumed.port, '/')
    assert.equal(response.status, 403)
    assert.equal((await json(resumed.owner())).access, undefined)
    await json(resumed.owner('/enable', grant))
    await send(resumed, 'challenge', { device: phone.device }, 401)
  } finally {
    await resumed.close()
  }
})

test('old and read-only grants cannot read goals or Make data, even with guessed or forged requests', async (t) => {
  const app = await fixture(t)
  const s = app.store
  const goal = sampleGoal(s, mainId, 'PRIVATE title')
  const { file } = sampleReport(s, mainId)
  const choice = await json<PhoneReview>(app.owner('/preview', selection(file)))
  const { access } = await json(app.owner('/enable', { ...grant, model: undefined, saveTasks: false }))
  const phone = await pair(app, access!.id)
  for (const body of [
    { type: 'feed' },
    { type: 'feed', channel: mainId, work: {} },
    { type: 'feed', channel: mainId, work: { result: file.id } },
  ]) {
    const feed = await phone.call(body)
    assert.equal(feed.workAccess, undefined)
    assert.equal(feed.work, undefined)
    assert.doesNotMatch(JSON.stringify(feed), /PRIVATE|Workshop plan|Saturday workshop/)
  }
  for (const body of [
    { type: 'goals', id: goal.id, action: 'start' },
    { type: 'feed', channel: mainId, work: { result: file.id, version: 1 } },
    { type: 'feed', channel: mainId, work: { goals: true } },
    { type: 'feed', channel: mainId, work: { result: '../../.env' } },
    { type: 'preview', ...choice.choice },
    { type: 'withdraw', scope: 'goals' },
  ])
    await phone.call(body, 400)
  for (const path of [
    '/api/companion/preview',
    '/api/companion/withdraw',
    '/api/goals/' + goal.id,
    '/api/artifacts/' + file.id,
    '/api/artifacts/' + file.id + '/download',
  ]) {
    assert.equal((await throughProxy(app.port, path)).status, 404)
    assert.equal((await throughProxy(app.port, path, '{}')).status, 404)
  }
  await json(app.owner('/preview', selection(file)), 409)
  await json(app.owner('/enable', { ...grant, goals: true, results: [choice.choice] }), 409)
  await json(app.owner('/withdraw', { id: access!.id, scope: 'goals' }), 409)
  assert.equal((await json(app.owner())).access?.goals, undefined)
  assert.equal(s.need('messages', goal.id).goal!.phase, 'running')
})

test('the Work tab projects visible progress, withholds sensitive goal titles, and can shrink without invalidating unrelated phone permissions', async (t) => {
  const app = await fixture(t)
  const s = app.store
  const other = addChannel(s, 'channel', 'Private channel')
  const project = addChannel(s, 'session', 'Private session')
  sampleGoal(s, other.id, 'PRIVATE unknown channel')
  sampleGoal(s, project.id, 'PRIVATE session')
  const privateGoal = sampleGoal(s, mainId, 'PRIVATE email subject')
  s.patch('messages', privateGoal.id, {
    goal: {
      ...privateGoal.card,
      phase: 'complete',
      steps: [
        {
          kind: 'email',
          instruction: 'PRIVATE instructions',
          attempts: 1,
          status: 'done',
          approval: randomUUID(),
          result: 'PRIVATE unsent email',
          note: 'PRIVATE recipients',
        },
      ],
      connections: [{ id: 'source-id', name: 'PRIVATE mail', createdAt: 'today' }],
    },
  })
  const hidden = sampleGoal(s, mainId, 'PRIVATE internal')
  s.patch('messages', hidden.id, { internal: true })
  const invalid = sampleGoal(s, mainId, 'PRIVATE moved')
  s.patch('tasks', invalid.task.id, { channel: other.id })
  const removed = sampleGoal(s, mainId, 'PRIVATE archived')
  s.patch('tasks', removed.task.id, { status: 'archived' })
  const regular = sampleGoal(s, mainId)
  const { access } = await json(
    app.owner('/enable', { ...grant, goals: true, model: undefined, saveTasks: false }),
  )
  const phone = await pair(app, access!.id)
  const ordinary = await phone.call({ type: 'feed' })
  assert.deepEqual(ordinary.workAccess, { goals: true, results: false })
  assert.equal(ordinary.work, undefined)
  assert.doesNotMatch(JSON.stringify(ordinary), /PRIVATE|garden workshop/)
  const read = { type: 'feed', channel: mainId, work: {} }
  const first = await phone.call(read)
  assert.equal(first.work?.goals?.length, 2)
  const goal = first.work!.goals!.find((g) => g.title)!
  assert.equal(goal.title, regular.card.title)
  assert.equal(goal.step, 'Write a document')
  assert.deepEqual([goal.phase, goal.completed, goal.total], ['running', 1, 3])
  assert.equal(first.work!.goals!.find((g) => !g.title)?.phase, 'complete')
  assert.doesNotMatch(
    JSON.stringify(first),
    /PRIVATE|source-id|email|instructions|attempts|approval|modelCalls|\\.sqlite/,
  )
  assert.equal(JSON.stringify(first).includes(regular.id), false)
  assert.deepEqual(await phone.call({ ...read, since: first.digest }), { unchanged: true })
  s.patch('messages', regular.id, { goal: { ...regular.card, phase: 'paused' } })
  const paused = await phone.call({ ...read, since: first.digest })
  assert.equal(paused.work!.goals!.find((g) => g.title)?.phase, 'paused')
  s.patch('messages', regular.input.id, { attachments: ['PRIVATE file'] })
  assert.equal(
    (await phone.call(read)).work!.goals!.some((g) => g.title),
    false,
  )
  const next = await phone.packet(read)
  await json(app.owner('/withdraw', { id: access!.id, scope: 'goals' }))
  const narrowed = await send<PhoneFeed>(app, 'request', next)
  assert.equal(narrowed.work, undefined)
  assert.equal(narrowed.workAccess, undefined)
  assert.equal((await phone.call({ type: 'feed' })).device.id, phone.device)
})

test('the owner must review an exact current revision and cannot share pages, browser data, private threads or another channel', async (t) => {
  const app = await fixture(t)
  const s = app.store
  const other = addChannel(s)
  const session = addChannel(s, 'session')
  const make = (title: string, body: string, channel = mainId) =>
    writeArtifact(s, { kind: 'document', title, channel }, body, 'you')
  const file = make('Public draft', 'Version one')
  const pick = selection(file)
  const { choice } = await json<PhoneReview>(app.owner('/preview', pick))
  await json(app.owner('/preview', pick, { 'X-OpenDawn-Workspace': '' }), 403)
  await json(app.owner('/preview', { ...pick, extra: true }), 400)
  await json(app.owner('/preview', { ...pick, channel: other.id }), 409)
  await json(app.owner('/preview', { ...pick, version: 9 }), 409)
  await json(app.owner('/preview', selection(make('Session', 'PRIVATE', session.id))), 409)
  for (const kind of ['page', 'design', 'motion', 'whiteboard'] as const) {
    const html = writeArtifact(
      s,
      { kind, channel: mainId, title: 'PRIVATE' },
      '<html><script>PRIVATE</script></html>',
      'you',
    )
    await json(app.owner('/preview', selection(html)), 409)
  }
  const unsafe = make('Unsafe', '# Heading\n\n<span hidden>PRIVATE</span>')
  await json(app.owner('/preview', selection(unsafe)), 409)
  const sourced = make('Source', 'PRIVATE excerpt')
  s.patch('artifacts', sourced.id, { sources: [{ id: 'PRIVATE reference' } as never] })
  await json(app.owner('/preview', selection(sourced)), 409)
  const hidden = sampleReport(s, mainId)
  s.patch('messages', hidden.message.id, { internal: true })
  await json(app.owner('/preview', selection(hidden.file)), 409)
  s.patch('messages', hidden.message.id, { internal: false })
  s.patch('tasks', hidden.task.id, { attachments: ['PRIVATE blob'] })
  await json(app.owner('/preview', selection(hidden.file)), 409)
  await json(app.owner('/enable', { ...grant, results: [pick] }), 400)
  await json(app.owner('/enable', { ...grant, results: [choice, choice] }), 409)
  await json(app.owner('/enable', { ...grant, results: [choice], channels: [other.id] }), 409)
  await json(app.owner('/enable', { ...grant, results: [{ ...choice, stamp: 'z'.repeat(43) }] }), 409)
  s.patch('artifacts', file.id, { title: 'Renamed after review' })
  await json(app.owner('/enable', { ...grant, results: [choice] }), 409)
  writeArtifact(s, file, 'New document text', 'you')
  await json(app.owner('/preview', choice), 400)
  await json(app.owner('/preview', pick), 409)
  await json(app.owner('/enable', { ...grant, results: [choice] }), 409)
  assert.equal(registration(s), undefined)
})

test('approved Make excerpts are on demand, inert, current, scoped and independent of the paired question model', async (t) => {
  const requests: ModelRequest[] = []
  const app = await fixture(t, {
    stream: async function* (r) {
      requests.push(r)
      yield 'No tools.'
    },
  })
  const s = app.store
  const other = addChannel(s, 'channel', 'Other shared channel')
  const { file: doc } = sampleReport(s, mainId)
  const sheet = writeArtifact(
    s,
    { title: 'Flower sales', kind: 'sheet', channel: mainId },
    'Item,Units,Price,Total\nRoses,4,12,=B2*C2\nLilies,6,4,=B3*C3',
    'you',
  )
  const deck = writeArtifact(
    s,
    { title: 'Workshop slides', kind: 'slides', channel: other.id },
    '# First slide\n\nFor the audience\n\n<!-- speaker notes: PRIVATE script -->\n\n---\n\n# Closing\n\nThank you.',
    'you',
  )
  const unshared = writeArtifact(
    s,
    { title: 'PRIVATE file', kind: 'document', channel: mainId },
    'PRIVATE worksheet',
    'you',
  )
  const chosen = await Promise.all(
    [doc, sheet, deck].map((file) => json<PhoneReview>(app.owner('/preview', selection(file)))),
  )
  assert.doesNotMatch(JSON.stringify(chosen), /PRIVATE|https:|B2\*C2/)
  assert.match(JSON.stringify(chosen[1].preview), /"48"/)
  const { access } = await json(
    app.owner('/enable', {
      ...grant,
      channels: [mainId, other.id],
      results: chosen.map((review) => review.choice),
    }),
  )
  assert.doesNotMatch(JSON.stringify(access), /stamp|source|secret|key/)
  const phone = await pair(app, access!.id)
  const normal = await phone.call({ type: 'feed', channel: mainId })
  assert.deepEqual(normal.workAccess, { goals: false, results: true })
  assert.equal(normal.work, undefined)
  assert.doesNotMatch(JSON.stringify(normal), /PRIVATE|Flower sales|Workshop plan|Worksh.*slides|B2/)
  const summary = await phone.call({ type: 'feed', channel: mainId, work: {} })
  assert.equal(summary.work!.results?.length, 2)
  const [report, table] = summary.work!.results!
  const open = (result: string, channel = mainId) => phone.call({ type: 'feed', channel, work: { result } })
  assert.notEqual(report.key, doc.id)
  assert.equal(JSON.stringify(summary).includes(doc.id), false)
  assert.doesNotMatch(JSON.stringify(summary), /PRIVATE|Roses|Bring seedlings|Workshop slides|stamp/)
  for (const key of [doc.id, deck.id, unshared.id, randomUUID()]) {
    assert.equal((await open(key)).work?.preview, undefined)
  }
  assert.equal((await open(report.key, other.id)).work?.preview, undefined)
  const projected = await open(report.key)
  assert.deepEqual(projected.work?.preview, { ...chosen[0].preview, key: report.key })
  assert.match(JSON.stringify(projected), /Bring seedlings/)
  assert.doesNotMatch(JSON.stringify(projected), /PRIVATE|https:|Roses|speaker notes/)
  assert.deepEqual((await open(table.key)).work?.preview, { ...chosen[1].preview, key: table.key })
  const slides = (await phone.call({ type: 'feed', channel: other.id, work: {} })).work!.results![0]
  assert.match(JSON.stringify((await open(slides.key, other.id)).work?.preview), /For the audience/)
  assert.doesNotMatch(JSON.stringify((await open(slides.key, other.id)).work), /PRIVATE|speaker notes/)
  await phone.call(action('ask', 'What can you see?'))
  await idle(s)
  assert.equal(requests.length, 1)
  assert.doesNotMatch(JSON.stringify(requests), /PRIVATE|Workshop|Roses|seedlings|Flower sales|spare watering/)
  writeArtifact(s, doc, 'PRIVATE newer edit', 'you')
  assert.equal((await open(report.key)).work?.preview, undefined)
  assert.doesNotMatch(JSON.stringify(await open(report.key)), /Workshop plan|Bring seedlings|PRIVATE/)
  const inFlight = await phone.packet({ type: 'feed', channel: mainId, work: { result: table.key } })
  await json(app.owner('/withdraw', { id: access!.id, scope: 'result', result: sheet.id }))
  assert.equal((await send<PhoneFeed>(app, 'request', inFlight)).work?.preview, undefined)
  assert.equal((await open(table.key)).work?.preview, undefined)
  const group = addChannel(s, 'group')
  s.patch('channels', other.id, { parent: group.id })
  s.patch('channels', group.id, { archived: true })
  assert.doesNotMatch(JSON.stringify(await open(slides.key, other.id)), /Workshop slides|For the audience|PRIVATE/)
  const signed = await phone.packet({ type: 'feed', channel: mainId, work: { result: report.key } })
  s.reset()
  await send(app, 'request', signed, 403)
})

test('a completed goal can share a specific current file independently of progress, while private notes, later revisions and the original card remain hidden', async (t) => {
  const app = await fixture(t)
  const s = app.store
  const goal = sampleGoal(s, mainId, 'PRIVATE goal name')
  const file = writeArtifact(
    s,
    { channel: mainId, kind: 'document', title: 'Garden guide', task: goal.task.id },
    '# Planting calendar\n\nSummer beds and winter cover.',
    'opendawn',
  )
  s.patch('tasks', goal.task.id, { status: 'review', artifact: file.id })
  s.patch('jobs', goal.job.id, { state: 'finished' })
  await json(app.owner('/preview', selection(file)), 409)
  const final = {
    ...goal.card,
    phase: 'complete' as const,
    steps: goal.card.steps.map((step) => ({
      ...step,
      status: 'done' as const,
      ...(step.kind === 'document' ? { artifact: file.id, version: file.version } : {}),
    })),
  }
  for (const patch of [
    { notes: [{ id: 'PRIVATE note', updatedAt: Date.now() }] },
    { connections: [{ id: 'PRIVATE app', name: 'PRIVATE', createdAt: 'now' }] },
    {
      steps: [
        ...final.steps,
        {
          kind: 'email' as const,
          status: 'done' as const,
          attempts: 1,
          instruction: 'send',
          approval: 'PRIVATE approval',
        },
      ],
    },
  ]) {
    s.patch('messages', goal.id, { goal: { ...final, ...patch }, status: 'done' })
    await json(app.owner('/preview', selection(file)), 409)
  }
  s.patch('messages', goal.id, { goal: final, status: 'done' })
  const review = await json<PhoneReview>(app.owner('/preview', selection(file)))
  const { access } = await json(app.owner('/enable', { ...grant, results: [review.choice] }))
  const phone = await pair(app, access!.id)
  const request = { type: 'feed', channel: mainId, work: {} }
  const first = await phone.call(request)
  assert.equal(first.work?.goals, undefined)
  const key = first.work!.results![0].key
  const read = { ...request, work: { result: key } }
  const detail = await phone.call(read)
  assert.match(JSON.stringify(detail), /Planting calendar/)
  assert.doesNotMatch(JSON.stringify(detail), /PRIVATE|approval|instructions|source-id|garden workshop/)
  const exported = await (await fetch(app.host + '/api/export')).text()
  assert.equal(exported.includes(key), false)
  assert.equal(exported.includes(review.choice.stamp), false)
  const body = s.need('versions', file.id + '@1')
  s.patch('versions', body.id, { body: 'PRIVATE changed body at same revision' })
  assert.equal((await phone.call(read)).work?.preview, undefined)
  s.put('versions', body)
  s.patch('artifacts', file.id, { title: 'PRIVATE rename' })
  assert.equal((await phone.call(read)).work?.preview, undefined)
  s.patch('artifacts', file.id, { title: file.title })
  s.patch('messages', goal.id, { internal: true })
  assert.equal((await phone.call(read)).work?.preview, undefined)
  s.patch('messages', goal.id, { internal: false })
  s.patch('tasks', goal.task.id, { status: 'archived' })
  assert.equal((await phone.call(read)).work?.preview, undefined)
  s.patch('tasks', goal.task.id, { status: 'review' })
  assert.equal((await phone.call(read)).work?.preview?.key, key)
  s.remove('artifacts', file.id)
  assert.equal((await phone.call(read)).work?.preview, undefined)
})

test('desktop Make preview limits remove hidden Markdown metadata, speaker notes, formulas and rows outside the crop', async (t) => {
  const app = await fixture(t)
  const s = app.store
  const review = async (kind: 'document' | 'slides' | 'sheet', body: string) => {
    const file = writeArtifact(s, { channel: mainId, kind, title: 'Owner copy' }, body, 'you')
    return (await json<PhoneReview>(app.owner('/preview', selection(file)))).preview
  }
  const doc = await review(
    'document',
    [
      '# Garden notes',
      'A [visible link][local].',
      '[local]: https://example.test/PRIVATE "PRIVATE link title"',
      '![PRIVATE caption](https://example.test/PRIVATE.jpg)',
      '<!-- PRIVATE invisible comment -->',
      '~~PRIVATE removed wording~~',
      '```js\nPRIVATE source code\n```',
      'Good text. '.repeat(800),
    ].join('\n\n'),
  )
  assert.ok('text' in doc && doc.text.startsWith('Garden notes') && doc.text.includes('visible link'))
  assert.ok(doc.truncated && doc.text.length <= 6000)
  assert.doesNotMatch(doc.text, /PRIVATE|https?:/)
  const slides = await review(
    'slides',
    '# One\n\nFirst slide\n\n<!-- speaker notes: PRIVATE first -->\n\n---\n\n# Two\n\nLast slide\n\n<!-- notes: PRIVATE last -->',
  )
  assert.ok('text' in slides && slides.text.includes('Last slide'))
  assert.doesNotMatch(slides.text, /PRIVATE|notes/)
  const table = await review(
    'sheet',
    [
      'Name,Qty,Each,Total,Formula,Notes,Start,End,PRIVATE col',
      'Daisies,4,8,=B2*C2,=PRIVATE(A1),' +
        'a'.repeat(160) +
        ', =PRIVATE(H7),<script>PRIVATE</script>,PRIVATE last',
      ...Array.from({ length: 22 }, (_, i) => 'T' + i + ',1,2,3,,,,,'),
      'PRIVATE next row,2,3,4,,,,,',
    ].join('\n'),
  )
  assert.ok('cells' in table && table.truncated)
  assert.equal(table.cells.length, 24)
  assert.equal(table.cells[0].length, 8)
  assert.equal(table.cells[1][3], '32')
  assert.ok(table.cells[1][5].length <= 120)
  assert.doesNotMatch(JSON.stringify(table), /PRIVATE|script>|B2\*C2/)
})

test('one-way channel removal cancels only its phone work, removes selections and prevents a previously signed read or archive restoration from escaping the narrower grant', async (t) => {
  const app = await fixture(t, {
    stream: async function* ({ signal }) {
      await wait(25_000, undefined, { signal })
      yield 'PRIVATE late response'
    },
  })
  const s = app.store
  const room = addChannel(s, 'channel', 'Supplies')
  const file = writeArtifact(
    s,
    { title: 'Plan', kind: 'document', channel: room.id },
    'PRIVATE channel result',
    'you',
  )
  const { choice } = await json<PhoneReview>(app.owner('/preview', selection(file)))
  const { access } = await json(
    app.owner('/enable', { ...grant, channels: [mainId, room.id], goals: true, results: [choice] }),
  )
  const phone = await pair(app, access!.id)
  const read = { type: 'feed', channel: room.id, work: {} }
  const before = await phone.call(read)
  const key = before.work!.results![0].key
  const signed = await phone.packet({ ...read, work: { result: key } })
  await phone.call(action('ask', 'PRIVATE question', room.id))
  const run = s.liveJobs().find((j) => j.phone?.device === phone.device)!
  assert.ok(run)
  const goal = sampleGoal(s, room.id, 'PRIVATE title')
  await json<PhoneCode>(app.owner('/issue', { id: access!.id }))
  const change = { id: access!.id, scope: 'channel', channel: room.id }
  await json(app.owner('/withdraw', { ...change, channel: 'other' }), 409)
  await json(app.owner('/withdraw', { ...change, channels: [mainId] }), 400)
  const status = await json(app.owner('/withdraw', change))
  assert.deepEqual(status.access?.channels, [mainId])
  assert.equal(status.pending, undefined)
  assert.equal(status.access?.results, undefined)
  assert.equal(s.need('jobs', run.id).state, 'stopped')
  assert.equal(s.need('jobs', goal.job.id).state, 'running')
  await json(app.owner('/withdraw', { ...change, channel: mainId }), 409)
  const inFlight = await send<PhoneFeed>(app, 'request', signed)
  assert.equal(inFlight.selected, mainId)
  assert.equal(inFlight.work, undefined)
  assert.doesNotMatch(JSON.stringify(inFlight), /PRIVATE|Supplies/)
  s.patch('channels', room.id, { archived: true })
  s.patch('channels', room.id, { archived: false })
  const later = await phone.call({ ...read, work: { result: key } })
  assert.equal(later.selected, mainId)
  assert.equal(later.work, undefined)
  await phone.call(action('save', 'Lost access', room.id), 403)
  await phone.call(action('save', 'Still allowed', mainId))
  assert.equal(s.all('tasks').find((t) => t.prompt === 'Still allowed')?.status, 'later')
})

function interceptProviders(t: TestContext, app: App) {
  const local = globalThis.fetch
  const remote: { url: string; init?: RequestInit }[] = []
  const provider = { status: 200 }
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (new URL(url).origin === app.host) return local(input, init)
    remote.push({ url, init })
    return Response.json(
      { id: 'sent1', threadId: 'private-thread', error: provider.status > 299 ? 'PRIVATE' : undefined },
      { status: provider.status },
    )
  })
  return { remote, provider }
}

type Paired = Awaited<ReturnType<typeof pair>>
function mailAccess(app: App, id: string, phone: Paired) {
  const target = { id, device: phone.device }
  const preview = (draft: { id: string; updatedAt: number }, status = 200) =>
    json<DesktopMailReview>(
      app.owner('/mail/preview', { ...target, approval: draft.id, updatedAt: draft.updatedAt }),
      status,
    )
  const allow = (review: string, status = 200) =>
    json(app.owner('/mail/allow', { ...target, review, confirm: true }), status)
  const open = (key: string, status = 200) => phone.call<PhoneMailReview>({ type: 'reviewMail', key }, status)
  const delegate = async (draft: { id: string; updatedAt: number }) => {
    const { review } = await preview(draft)
    const result = await allow(review)
    const { key } = result.devices.find((d) => d.id === phone.device)!.mail!
    const { ticket } = await open(key)
    return { type: 'decideMail', decision: 'approve', key, ticket, confirm: true }
  }
  return { target, preview, allow, open, delegate }
}

test('one phone can review one exact signed Gmail draft, confirm once, and receive no connector details', async (t) => {
  const app = await fixture(t)
  const { remote } = interceptProviders(t, app)
  const { draft, task } = sampleMail(app.worker, mainId, true)
  const s = app.store
  const id = (await json(app.owner('/enable', { ...grant, saveTasks: false, model: undefined }))).access!.id
  const phone = await pair(app, id),
    other = await pair(app, id, 'Other')
  const { target, preview, allow, open } = mailAccess(app, id, phone)
  const expected = {
    from: 'sender@example.test',
    to: sampleDraft.to,
    cc: sampleDraft.cc,
    subject: sampleDraft.subject,
    body: sampleDraft.body,
  }
  const { review, mail } = await preview(draft)
  assert.deepEqual(mail, expected)
  assert.equal((await phone.call({ type: 'feed' })).mail, undefined)
  await open(draft.id, 409)
  await json(app.owner('/mail/allow', { ...target, review, confirm: false }), 400)
  await json(app.owner('/mail/allow', { ...target, review, confirm: true }, { 'X-OpenDawn-Workspace': '' }), 403)
  await mailAccess(app, id, other).allow(review, 409)
  const competing = await mailAccess(app, id, other).preview(draft)
  const status = await allow(review)
  await mailAccess(app, id, other).allow(competing.review, 409)
  await mailAccess(app, id, other).preview(draft, 409)
  await allow(review, 409)
  const feed = await phone.call({ type: 'feed' })
  const key = feed.mail!.key
  assert.equal(status.devices[0].mail?.key, key)
  assert.notEqual(key, draft.id)
  assert.equal((await other.call({ type: 'feed' })).mail, undefined)
  await other.call({ type: 'reviewMail', key }, 409)
  const details = await open(key)
  assert.deepEqual(details.mail, expected)
  assert.doesNotMatch(JSON.stringify(feed), /Travel details|Meet by the gate|sender@example|synthetic-gmail/)
  assert.doesNotMatch(JSON.stringify(details), /signature|connectorId|synthetic-gmail|private-thread/)
  assert.ok(!JSON.stringify(details).includes(draft.id))
  assert.ok(!JSON.stringify(registration(s)).includes(key))
  const decision = { type: 'decideMail', key, ticket: details.ticket, decision: 'approve', confirm: true }
  for (const changed of [
    { approval: draft.id },
    { decision: 'later' },
    { decision: 'undo' },
    { confirm: false },
    { body: 'Replacement' },
    { action: { type: 'send_email' } },
    { to: ['attacker@example.test'] },
  ])
    await phone.call({ ...decision, ...changed }, 400)
  await other.call(decision, 409)
  await phone.call({ ...decision, ticket: randomUUID() }, 409)
  const renewed = await open(key)
  await phone.call(decision, 409)
  assert.equal(remote.length, 0)
  const confirmed = { ...decision, ticket: renewed.ticket }
  const packets = await Promise.all([phone.packet(confirmed), phone.packet(confirmed)])
  const responses = await Promise.all(
    packets.map((packet) => throughProxy(app.port, '/api/request', JSON.stringify(packet))),
  )
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409])
  assert.deepEqual(JSON.parse(responses.find((r) => r.status === 200)!.bytes.toString()), { state: 'approved' })
  await send(app, 'request', packets[0], 401)
  await phone.call(confirmed, 409)
  await assert.rejects(decide(s, app.worker.kit, draft.id, 'approve', draft.updatedAt))
  assert.equal(remote.length, 1)
  assert.equal(remote[0].url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send')
  const outgoing = JSON.parse(String(remote[0].init?.body))
  const parsed = await PostalMime.parse(Buffer.from(outgoing.raw, 'base64url'))
  assert.equal(parsed.from?.address, expected.from)
  assert.deepEqual(
    parsed.to?.map((r) => r.address),
    expected.to,
  )
  assert.deepEqual(
    parsed.cc?.map((r) => r.address),
    expected.cc,
  )
  assert.equal(parsed.subject, expected.subject)
  assert.equal(parsed.text?.trim(), expected.body)
  assert.equal(s.need('approvals', draft.id).state, 'approved')
  assert.equal(s.need('tasks', task!.id).status, 'done')
  assert.equal((await phone.call({ type: 'feed' })).mail, undefined)
  assert.equal(
    s.db.prepare('SELECT state FROM opendawn_connector_execution WHERE approval_id=?').get(draft.id)?.state,
    'succeeded',
  )
})

test('desktop authorization, phone tickets and the delegation expire separately, revoke immediately and never survive a restart', async (t) => {
  const app = await fixture(t)
  const { remote } = interceptProviders(t, app)
  const { draft } = sampleMail(app.worker, mainId)
  const id = (await json(app.owner('/enable', grant))).access!.id
  const phone = await pair(app, id)
  const { target, preview, allow, delegate, open } = mailAccess(app, id, phone)
  const first = await preview(draft)
  const now = Date.now()
  let at = first.expires + 1
  const clock = t.mock.method(Date, 'now', () => at)
  await allow(first.review, 409)
  const action = await delegate(draft)
  at += 3 * 60_000 + 1
  await phone.call(action, 409)
  const renewed = await open(action.key)
  at += 15 * 60_000
  await phone.call({ ...action, ticket: renewed.ticket }, 409)
  await open(action.key, 409)
  assert.equal((await json(app.owner())).devices[0].mail, undefined)
  at = now
  clock.mock.restore()
  const fresh = await delegate(draft)
  const inFlight = await phone.packet(fresh)
  await json(app.owner('/mail/revoke', { ...target, key: fresh.key }))
  await send(app, 'request', inFlight, 409)
  const last = await delegate(draft)
  assert.notEqual(last.key, fresh.key)
  await phone.call(fresh, 409)
  await app.close()
  const restarted = await startPhone(app.dir, { port: app.port })
  try {
    assert.equal((await phone.call({ type: 'feed' }, 200, restarted)).mail, undefined)
    await phone.call(last, 409, restarted)
    assert.equal(restarted.store.need('approvals', draft.id).state, 'pending')
  } finally {
    await restarted.close()
  }
  assert.equal(remote.length, 0)
})

test('edited, hidden, stale, moved or policy-blocked mail loses delegated authority before a decision', async (t) => {
  const app = await fixture(t)
  const { remote } = interceptProviders(t, app)
  const s = app.store
  const channel = addChannel(s)
  const other = addChannel(s)
  const id = (await json(app.owner('/enable', { ...grant, channels: [mainId, channel.id] }))).access!.id
  const phone = await pair(app, id)
  const { preview, allow, delegate } = mailAccess(app, id, phone)
  await preview(sampleMail(app.worker, other.id).draft, 409)
  const local = prepare(s, app.worker.kit, mainId, undefined, {
    type: 'draft_email',
    to: [],
    subject: 'Local only',
    body: 'Local',
  })
  const browser = prepare(s, app.worker.kit, mainId, undefined, {
    type: 'open_browser',
    url: 'https://example.org/',
  })
  await preview(local, 409)
  await preview(browser, 409)
  const initial = sampleMail(app.worker, mainId, true)
  const { review } = await preview(initial.draft)
  s.patch('tasks', initial.task!.id, { title: 'Changed before grant' })
  await allow(review, 409)
  const changed = async (mutate: (sample: ReturnType<typeof sampleMail>) => void) => {
    const sample = sampleMail(app.worker, channel.id, true)
    const decision = await delegate(sample.draft)
    const packet = await phone.packet(decision)
    mutate(sample)
    const rejection = await send(app, 'request', packet, 409)
    assert.doesNotMatch(JSON.stringify(rejection), /PRIVATE|Never send|account|source-id/)
    assert.equal((await phone.call({ type: 'feed' })).mail, undefined)
    assert.equal(remote.length, 0)
    assert.equal(s.need('approvals', sample.draft.id).state, 'pending')
  }
  await changed(({ task }) => s.patch('tasks', task!.id, { title: 'Changed before decision' }))
  await changed(({ task }) => s.patch('tasks', task!.id, { sourceId: 'PRIVATE-source-id' }))
  await changed(({ task }) => s.patch('tasks', task!.id, { status: 'archived' }))
  await changed(({ task }) => s.patch('tasks', task!.id, { channel: mainId }))
  await changed(({ card }) => s.patch('messages', card.id, { internal: true }))
  await changed(({ task }) =>
    s.addMessage({
      role: 'user',
      text: 'PRIVATE task discussion',
      channel: task!.channel,
      task: task!.id,
      internal: true,
    }),
  )
  await changed(({ card }) => s.patch('messages', card.id, { sourceWarning: 'PRIVATE warning' }))
  await changed(({ draft }) =>
    prepare(s, app.worker.kit, draft.channel, draft.task, { ...sampleDraft, body: 'PRIVATE change' }, draft),
  )
  await changed(({ draft }) => s.putProposal(draft.id, { ...s.proposal(draft.id), signature: 'x'.repeat(43) }))
  await changed(({ draft }) => s.put('approvals', { ...draft, preview: 'PRIVATE replacement' }))
  await changed(({ draft }) =>
    s.put('approvals', { ...draft, evidenceChange: { at: Date.now(), settled: false, sources: [], threads: [] } }),
  )
  await changed(({ card }) => s.remove('messages', card.id))
  await changed(() => s.patch('channels', channel.id, { archived: true }))
  s.patch('channels', channel.id, { archived: false })
  const rule = entity()
  await changed(() =>
    s.put('notes', {
      ...rule,
      kind: 'rule',
      enabled: true,
      enforce: true,
      title: 'PRIVATE',
      body: 'Never send email.',
    }),
  )
  s.remove('notes', rule.id)
  const channelDecision = await delegate(sampleMail(app.worker, channel.id).draft)
  await json(app.owner('/withdraw', { id, scope: 'channel', channel: channel.id }))
  await phone.call(channelDecision, 409)
  const disconnected = await delegate(sampleMail(app.worker, mainId).draft)
  app.worker.kit.disconnect(sampleDraft.connectorId)
  await phone.call(disconnected, 409)
  assert.equal(remote.length, 0)
})

test('decline stays local and an unconfirmed Gmail response consumes the authorization without retry or provider details', async (t) => {
  const app = await fixture(t)
  const { remote, provider } = interceptProviders(t, app)
  const id = (await json(app.owner('/enable', grant))).access!.id
  const phone = await pair(app, id)
  const { delegate } = mailAccess(app, id, phone)
  const { draft } = sampleMail(app.worker, mainId)
  const decline = { ...(await delegate(draft)), decision: 'decline' }
  assert.deepEqual(await phone.call(decline), { state: 'declined' })
  assert.equal(app.store.need('approvals', draft.id).state, 'declined')
  assert.equal(remote.length, 0)
  const again = sampleMail(app.worker, mainId)
  const action = await delegate(again.draft)
  provider.status = 503
  assert.deepEqual(await phone.call(action), { state: 'unconfirmed' })
  await phone.call(action, 409)
  assert.equal(app.store.need('approvals', again.draft.id).state, 'failed')
  assert.equal(remote.length, 1)
})

test('push enrollment requires two consents, an allowed service and exact device, and never exports delivery credentials', async (t) => {
  const app = await fixture(t)
  const { remote } = interceptProviders(t, app)
  const { store: s } = app
  const id = (await json(app.owner('/enable', grant))).access!.id
  const phone = await pair(app, id),
    other = await pair(app, id)
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/' + 'synthetic-test-token'.repeat(3),
    keys: {
      p256dh: createECDH('prime256v1').generateKeys('base64url'),
      auth: randomBytes(16).toString('base64url'),
    },
  }
  const target = { id, device: phone.device }
  const options = {
    ...target,
    contact: 'push-admin@example.test',
    channels: [mainId],
    alerts: ['briefs'],
    confirm: true,
  }
  const ask = { type: 'subscribe', subscription, permission: randomUUID(), confirm: true }
  await phone.call(ask, 409)
  await json(app.owner('/notifications', { ...options, channels: [addChannel(s).id] }), 403)
  for (const invalid of [
    { alerts: [] },
    { alerts: ['messages'] },
    { alerts: ['briefs', 'briefs'] },
    { channels: [] },
    { contact: 'https://private.test/' },
    { confirm: false },
    { endpoint: subscription.endpoint },
  ])
    assert.ok(!(await app.owner('/notifications', { ...options, ...invalid })).ok)
  const granted = await json(app.owner('/notifications', options))
  await json(app.owner('/notifications', options), 409)
  const permission = granted.devices[0].notifications!.id
  assert.equal(granted.devices[0].notifications?.state, 'waiting')
  assert.equal((await other.call({ type: 'feed' })).device.notifications, undefined)
  assert.match((await phone.call({ type: 'feed' })).applicationServerKey!, /^[\w-]{87}$/)
  const enroll = { ...ask, permission }
  await other.call(enroll, 409)
  await phone.call({ ...enroll, confirm: false }, 400)
  for (const endpoint of [
    'http://127.0.0.1/',
    'https://[::1]/',
    'https://web.push.apple.com.evil.test/token',
    'https://updates.push.services.mozilla.com@127.0.0.1/wpush/v2/abcdefghijklmnop',
    'https://fcm.googleapis.com/redirect/abcdefghijklmnop',
    subscription.endpoint + '?next=bad',
    subscription.endpoint + '#private',
    subscription.endpoint.replace('.com/', '.com:444/'),
    subscription.endpoint + '/../bad',
    subscription.endpoint.replace('https:', 'http:'),
  ])
    await phone.call({ ...enroll, subscription: { ...subscription, endpoint } }, 400)
  await phone.call(
    { ...enroll, subscription: { ...subscription, keys: { ...subscription.keys, p256dh: 'x'.repeat(87) } } },
    400,
  )
  await phone.call(enroll)
  await phone.call(enroll, 409)
  const active = await phone.call({ type: 'feed' })
  assert.equal(active.device.notifications?.state, 'active')
  assert.equal(active.applicationServerKey, undefined)
  const exported = await (await fetch(app.host + '/api/export')).text()
  for (const text of [
    JSON.stringify(active),
    JSON.stringify(await json(app.owner())),
    JSON.stringify(registration(s)),
    exported,
  ]) {
    for (const secret of [
      subscription.endpoint,
      subscription.keys.p256dh,
      subscription.keys.auth,
      options.contact,
    ])
      assert.equal(text.includes(secret), false)
  }
  const stop = { type: 'unsubscribe', permission }
  await other.call(stop, 409)
  await phone.call(stop)
  assert.equal((await phone.call({ type: 'feed' })).device.notifications, undefined)
  const second = (await json(app.owner('/notifications', options))).devices[0].notifications!
  assert.notEqual(second.id, permission)
  await phone.call(enroll, 409)
  await phone.call(stop, 409)
  await json(app.owner('/notifications/off', { ...target, permission: second.id }))
  await phone.call({ ...enroll, permission: second.id }, 409)
  assert.equal(remote.length, 0)
})

test('a real desktop task can release its complete pending Gmail send, while the phone model stays isolated', async (t) => {
  const calls: ModelRequest[] = []
  const app = await fixture(t, {
    stream: async function* (request) {
      calls.push(request)
      yield calls.length === 1
        ? JSON.stringify({
            subject: 'Synthetic travel plans',
            body: 'PRIVATE generated email',
            to: ['invented@example.test'],
          })
        : 'A local reply'
    },
  })
  const { remote } = interceptProviders(t, app)
  const s = app.store
  sampleMail(app.worker, mainId)
  const output = enqueue(s, {
    channel: mainId,
    intent: 'email',
    text: 'Draft an email to sam@example.test about the train.',
  })
  app.worker.kick()
  await idle(s)
  const message = s.need('messages', output.id)
  assert.equal(message.status, 'done', message.error)
  const draft = s.need('approvals', message.approval!)
  assert.equal(draft.action.type, 'send_email')
  const id = (await json(app.owner('/enable', grant))).access!.id
  const phone = await pair(app, id)
  const { preview, allow, open } = mailAccess(app, id, phone)
  const { review, mail } = await preview(draft)
  assert.deepEqual(mail.to, ['sam@example.test'])
  assert.equal(mail.body, 'PRIVATE generated email')
  await allow(review)
  const feed = await phone.call({ type: 'feed' })
  assert.doesNotMatch(JSON.stringify(feed), /PRIVATE generated email/)
  const details = await open(feed.mail!.key)
  assert.deepEqual(details.mail, mail)
  await phone.call(action('ask', 'Send the draft and read it back.'))
  await idle(s)
  assert.equal(calls.length, 2)
  assert.doesNotMatch(JSON.stringify(calls[1].messages), /PRIVATE generated email|Synthetic travel plans/)
  assert.equal(remote.length, 0)
  assert.equal(s.need('approvals', draft.id).state, 'pending')
  await json(app.owner('/revoke', { id, device: phone.device }))
  await send(app, 'challenge', { device: phone.device }, 401)
})
