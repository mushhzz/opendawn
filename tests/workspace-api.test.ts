import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { listen } from '../server/app.ts'
import { Store, entity } from '../server/store.ts'
import { enqueue, newTask } from '../server/intent.ts'
import { mainId, type Workspace, type Channel, type Message, type Artifact, type Approval } from '../shared/app.ts'
import { appFixture, folder, idle, workspace } from './harness.ts'

async function fixture(t: TestContext) {
  const app = await appFixture(t)
  const url = await listen(app.server)
  const call = (path: string, method = 'GET', body?: object, headers?: Record<string, string>) =>
    fetch(url + '/api/' + path, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: url, 'X-OpenDawn': '1', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    })
  const json = async <T>(path: string, method = 'GET', body?: object) => {
    const response = await call(path, method, body)
    assert.ok(response.ok, 'Request to ' + path + ' received ' + response.status)
    return (await response.json()) as T
  }
  return { ...app, url, call, json }
}

test('loopback service requires its own host, same origin and explicit writes', async (t) => {
  const { url, call, store: s } = await fixture(t)
  const initial = await call('state')
  assert.equal(initial.status, 200)
  assert.match(initial.headers.get('Content-Security-Policy') || '', /frame-ancestors 'none'/)
  assert.equal(initial.headers.get('Cache-Control'), 'no-store')
  assert.equal(initial.headers.get('Access-Control-Allow-Origin'), null)
  assert.equal(initial.headers.get('X-Content-Type-Options'), 'nosniff')
  const body = (await initial.json()) as Workspace
  assert.equal(body.settings.model.provider, 'ollama')
  assert.equal(body.settings.notifications, false)
  assert.equal(body.settings.prepare, false)
  assert.equal(body.connectors.length, 1)
  assert.equal(body.connectors[0].builtin, 'inbox')
  for (const headers of [
    { Origin: 'https://example.org' },
    { Origin: 'null' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { 'X-OpenDawn': '0' },
  ] as Record<string, string>[]) {
    assert.equal((await call('settings', 'PATCH', { name: 'External' }, headers)).status, 403)
  }
  assert.equal(
    (
      await fetch(url + '/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: '{"name":"External"}',
      })
    ).status,
    403,
  )
  const host = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(url + '/api/health', { headers: { Host: 'example.org:' + new URL(url).port } }, (r) => {
      r.resume()
      resolve(r.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(host, 403)
  // No desktop reads, even when a proxy rewrites Host and Origin to loopback.
  for (const header of [
    'Forwarded',
    'X-Forwarded-Host',
    'X_Forwarded_For',
    'Tailscale-User-Login',
    'X-Real-IP',
    'Via',
  ]) {
    assert.equal((await call('state', 'GET', undefined, { [header]: 'example.org' })).status, 403, header)
  }
  assert.equal((await call('state', 'GET', undefined, { Origin: 'http://localhost:3000' })).status, 403)
  assert.equal(s.settings.name, body.settings.name)
  assert.equal((await call('settings', 'PATCH', { name: 'Local' })).status, 200)
  assert.equal(s.settings.name, 'Local')
})

test('online provider changes require consent for each new service, invalid preferences do not commit', async (t) => {
  const { call, store: s } = await fixture(t)
  const online = { provider: 'codex', model: '' }
  assert.equal((await call('settings', 'PATCH', { model: online })).status, 400)
  assert.equal(s.settings.model.provider, 'ollama')
  assert.equal((await call('settings', 'PATCH', { model: online, confirmOnline: true })).status, 200)
  assert.equal((await call('settings', 'PATCH', { model: { provider: 'claude', model: '' } })).status, 400)
  assert.equal(s.settings.model.provider, 'codex')
  const rev = s.revision
  for (const invalid of [
    { timezone: 'Australia/Imaginary' },
    { quietStart: '24:01' },
    { model: { provider: 'custom', model: 'my-model' } },
    { theme: 'invisible' },
  ]) {
    assert.equal((await call('settings', 'PATCH', invalid)).status, 400)
  }
  assert.equal(s.revision, rev)
})

test('atomic workspace updates roll back on failure, publish once, persist and lock out a second writer', (t) => {
  const dir = folder(t)
  let s = new Store(dir)
  try {
    let changes = 0
    s.onChange = () => changes++
    const first = s.revision
    assert.throws(() => new Store(dir), /already running/)
    assert.throws(
      () =>
        s.atomic(() => {
          s.addMessage({ channel: mainId, text: 'temporary', role: 'notice' })
          s.meta('preferences', { ...s.settings, name: 'Temporary' })
          throw new Error('undo')
        }),
      /undo/,
    )
    assert.equal(changes, 0)
    assert.equal(s.revision, first)
    assert.equal(
      s.all('messages').some((m) => m.text === 'temporary'),
      false,
    )
    s.atomic(() => {
      s.meta('preferences', { ...s.settings, name: 'Test user' })
      s.atomic(() => s.addMessage({ channel: mainId, text: 'durable', role: 'notice' }))
    })
    assert.equal(s.revision, first + 1)
    assert.equal(changes, 1)
    s.close()
    s = new Store(dir)
    assert.equal(s.settings.name, 'Test user')
    assert.equal(s.all('messages').at(-1)!.text, 'durable')
    assert.equal(s.revision, first + 1)
    assert.equal(statSync(join(dir, 'opendawn.sqlite')).mode & 0o077, 0)
  } finally {
    s.close()
  }
})
test('local inference resumes after interruption, hosted requests, approved visits and external actions never replay', (t) => {
  const s = workspace(t)
  const create = (text: string) => {
    const reply = enqueue(s, { channel: mainId, text, intent: 'task' })
    const j = s.jobForMessage(reply.id)!
    s.patch('jobs', j.id, { state: 'running' })
    s.patch('messages', reply.id, { status: 'writing', text: 'partial' })
    return j
  }
  const local = create('Create a report')
  const web = create('Read a shared page')
  s.patch('jobs', web.id, { mode: 'readBrowser', approvedUrl: 'https://example.org/' })
  s.meta('preferences', { ...s.settings, model: { provider: 'codex', model: '' } })
  const online = create('Prepare a report')
  const tsk = newTask(s, { channel: mainId, text: 'Send a draft' }, 'input')
  const approval = s.put('approvals', {
    ...entity(),
    task: tsk.id,
    channel: mainId,
    title: 'Mail',
    state: 'running',
    preview: 'Pending',
    action: { type: 'draft_email', subject: 'Test', to: [], body: 'Message' },
  })
  s.recover()
  assert.deepEqual(
    s.liveJobs().map((j) => j.id),
    [local.id],
  )
  assert.equal(s.need('messages', local.output).text, '')
  assert.equal(s.need('tasks', local.task!).status, 'queued')
  for (const j of [web, online]) {
    assert.equal(s.need('jobs', j.id).state, 'stopped')
    assert.equal(s.need('messages', j.output).status, 'stopped')
    assert.equal(s.need('tasks', j.task!).status, 'stopped')
  }
  assert.equal(s.need('approvals', approval.id).state, 'failed')
  assert.equal(s.need('tasks', tsk.id).status, 'failed')
})

test('concurrent duplicate submits share a single job and streamed answer', async (t) => {
  const { json, store: s, calls } = await fixture(t)
  const body = { channel: mainId, text: 'How are you today?', idempotencyKey: randomUUID() }
  const replies = await Promise.all(Array.from({ length: 8 }, () => json<Message>('messages', 'POST', body)))
  await idle(s)
  assert.equal(new Set(replies.map((m) => m.id)).size, 1)
  assert.equal(calls.length, 1)
  assert.equal(s.all('messages').filter((m) => m.role === 'user').length, 1)
  assert.equal(s.need('messages', replies[0].id).text, 'A local response.')
})
test('group deletion releases its channels, and deleting a channel preserves work but removes its data and schedules', async (t) => {
  const { call, json, store: s, url } = await fixture(t)
  const group = await json<Channel>('channels', 'POST', { kind: 'group', title: 'Work' })
  const channel = await json<Channel>('channels', 'POST', { kind: 'channel', title: 'Workshop', parent: group.id })
  assert.equal((await call('messages', 'POST', { channel: group.id, text: 'Hello' })).status, 400)
  assert.equal((await call('channels/' + mainId, 'DELETE')).status, 400)
  await call('channels/' + group.id, 'DELETE')
  assert.equal(s.need('channels', channel.id).parent, undefined)
  const artifact = await json<Artifact>('artifacts', 'POST', {
    channel: channel.id,
    title: 'Sample',
    kind: 'document',
    body: '# Saved work',
  })
  const { id } = (await (
    await fetch(url + '/api/attachments?name=meeting.txt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-OpenDawn': '1' },
      body: 'Example content',
    })
  ).json()) as { id: string }
  await json<Message>('messages', 'POST', { channel: channel.id, text: 'Summarize this', attachments: [id] })
  await idle(s)
  await json<Message>('messages', 'POST', { channel: channel.id, text: 'Remind me in five minutes to stretch' })
  await call('attachments/' + id, 'DELETE')
  assert.ok(s.get('attachments', id))
  assert.equal((await call('channels/' + channel.id, 'DELETE')).status, 204)
  assert.equal(s.get('attachments', id), undefined)
  assert.equal(
    s.all('routines').some((r) => r.channel === channel.id),
    false,
  )
  assert.equal(
    s.all('messages').some((m) => m.channel === channel.id),
    false,
  )
  assert.equal(s.need('artifacts', artifact.id).channel, mainId)
  assert.equal(s.need('versions', artifact.id + '@1').body, '# Saved work')
})
test('stale editor and approval revisions cannot overwrite or run a later change', async (t) => {
  const { call, json, worker, store: s } = await fixture(t)
  const file = await json<Artifact>('artifacts', 'POST', {
    title: 'A',
    channel: mainId,
    kind: 'document',
    body: 'First',
  })
  const path = 'artifacts/' + file.id
  const changed = await json<Artifact>(path, 'PUT', { version: file.version, body: 'Second' })
  assert.equal(changed.version, 2)
  assert.equal((await call(path, 'PUT', { version: file.version, body: 'Third' })).status, 409)
  assert.equal(s.need('versions', file.id + '@2').body, 'Second')
  const action = {
    type: 'create_file',
    connectorId: worker.kit.list()[0].id,
    filename: 'proposal.md',
    content: 'First',
  }
  const proposal = await json<Approval>('approvals', 'POST', { channel: mainId, action })
  const review = 'approvals/' + proposal.id
  const edited = await json<Approval>(review, 'PUT', {
    updatedAt: proposal.updatedAt,
    action: { ...action, content: 'Second' },
  })
  assert.equal(
    (await call(review + '/decide', 'POST', { updatedAt: proposal.updatedAt, decision: 'approve' })).status,
    409,
  )
  assert.deepEqual(readdirSync(worker.kit.inboxPath), [])
  const responses = await Promise.all(
    [1, 2].map(() => call(review + '/decide', 'POST', { updatedAt: edited.updatedAt, decision: 'approve' })),
  )
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409])
  assert.equal(readFileSync(join(worker.kit.inboxPath, 'proposal.md'), 'utf-8'), 'Second')
  assert.equal(s.need('approvals', edited.id).state, 'approved')
  assert.deepEqual(readdirSync(worker.kit.inboxPath), ['proposal.md'])
})
