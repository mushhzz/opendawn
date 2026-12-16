import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { mainId, type Channel, type Compose, type Message } from '../shared/app.ts'
import type { ProjectHandoffContext, ProjectHandoffLink } from '../shared/projects.ts'
import { listen } from '../server/app.ts'
import { enqueue } from '../server/intent.ts'
import { assertHandoff, assertQueuedHandoff, handoffContext, parseHandoff } from '../server/projects/handoff.ts'
import { Projects } from '../server/projects/index.ts'
import { addChannel, appFixture, folder, idle, workspace } from './harness.ts'

test('a handoff needs an exact active coding session and preserves the complete user instruction', (t) => {
  const s = workspace(t)
  const garden = addChannel(s, 'session', 'Garden')
  const planner = addChannel(s, 'session', 'Garden Planner')
  const paths = addChannel(s, 'session', 'Road to Mars')
  addChannel(s, 'channel', 'Garden')
  const archived = addChannel(s, 'session', 'Garden')
  s.patch('channels', archived.id, { archived: true })
  const before = s.all('channels')
  const payload = 'Fix the title: keep “Garden”!\n- Do not change the API.\n- Keep src/a.ts.'
  for (const [session, prefix] of [
    [garden, 'Tell the Garden coding session to '],
    [garden, 'Ask my coding session named Garden to '],
    [garden, 'Please tell the garden coding session: '],
    [garden, 'Send an update to [Garden] '],
    [garden, 'Send an update to Garden: '],
    [garden, 'Send an update to my Garden coding session — '],
    [planner, 'Ask the Garden Planner session to '],
    [planner, 'Ask my coding session called “Garden Planner” to '],
    [paths, 'Can you ask my coding session named "Road to Mars" to '],
    [paths, 'Tell the “Road to Mars” coding session to '],
  ] as const) {
    assert.deepEqual(
      parseHandoff(prefix + payload, before),
      {
        status: 'ready',
        link: { type: 'handoff', id: session.id, title: session.title, text: payload },
      },
      prefix,
    )
  }
  assert.deepEqual(parseHandoff('Send an update to Garden: the session moved to Thursday.', before), {
    status: 'ready',
    link: { type: 'handoff', id: garden.id, title: 'Garden', text: 'the session moved to Thursday.' },
  })
  assert.deepEqual(s.all('channels'), before)
  assert.deepEqual(s.all('jobs'), [])
})

test('an ordinary chat, ambiguous name or missing payload never routes to a guessed session', (t) => {
  const s = workspace(t)
  addChannel(s, 'session', 'Garden')
  addChannel(s, 'session', 'GARDEN')
  const old = addChannel(s, 'session', 'Archive')
  s.patch('channels', old.id, { archived: true })
  const parse = (input: string) => parseHandoff(input, s.all('channels'))
  assert.equal(parse('Tell the Garden coding session to fix this.')?.status, 'ambiguous')
  assert.equal(parse('Tell the Gard coding session to fix this.')?.status, 'missing')
  assert.equal(parse('Ask the coding session named Archive to explain it.')?.status, 'missing')
  assert.equal(parse('Ask my coding session to build it.')?.status, 'missing')
  addChannel(s, 'session', 'Coast')
  assert.equal(parse('Tell the Coast coding session to')?.status, 'empty')
  for (const input of [
    'Can you clarify what “Tell the Coast coding session to ship” means?',
    'Tell John to attend a coding session on Monday.',
    'Ask the planning session when it ends.',
    'Send an update to Ada: see you Monday.',
    'Send an update to Coastal: we moved the review.',
    'Please do not tell the Coast coding session to edit this.',
    'Tell me about the Garden session.',
  ])
    assert.equal(parse(input), undefined, input)
})

test('the review binds the exact recipient, source, model, selection, file hashes and project at queue time', (t) => {
  const s = workspace(t)
  const projects = new Projects(s)
  const garden = addChannel(s, 'session', 'Garden')
  const source = addChannel(s, 'channel', 'Main team')
  const dir = folder(t)
  const path = join(dir, 'app.ts')
  writeFileSync(path, 'export const version = 1\n')
  projects.connect(garden.id, dir)
  projects.select(garden.id, ['app.ts'])
  const link: ProjectHandoffLink = { type: 'handoff', id: garden.id, title: garden.title, text: 'Draft text' }
  const card = s.addMessage({ channel: source.id, role: 'assistant', text: 'Review first.', command: true, link })
  const { guard } = handoffContext(s, projects, garden.id)
  const compose: Compose = {
    channel: garden.id,
    text: 'Edited text',
    handoff: { message: card.id, guard },
    idempotencyKey: card.id,
  }
  const verify = (override: Partial<Compose> = {}) => assertHandoff(s, projects, { ...compose, ...override })
  const queued = () => assertQueuedHandoff(s, projects, garden.id, guard)
  verify()
  assert.equal(queued().files[0].content, 'export const version = 1\n')
  assert.throws(() => verify({ channel: source.id }), /unavailable/)
  assert.throws(() => verify({ idempotencyKey: randomUUID() }), /Review/)
  assert.throws(() => verify({ quote: source.id }), /only your reviewed message/)
  assert.throws(() => verify({ text: '  ' }), /only your reviewed message/)
  s.patch('channels', source.id, { archived: true })
  assert.throws(() => verify(), /unavailable/)
  s.patch('channels', source.id, { archived: false })
  s.patch('channels', garden.id, { title: 'Renamed' })
  assert.throws(() => verify(), /renamed/)
  assert.throws(queued, /changed/)
  s.patch('channels', garden.id, { title: garden.title })
  const settings = s.settings
  s.meta('preferences', { ...settings, model: { provider: 'ollama', model: 'synthetic:1b' } })
  assert.throws(queued, /changed/)
  s.meta('preferences', settings)
  projects.select(garden.id, [])
  assert.throws(queued, /changed/)
  projects.select(garden.id, ['app.ts'])
  writeFileSync(path, 'export const version = 2\n')
  assert.throws(queued, /changed/)
  writeFileSync(path, 'export const version = 1\n')
  verify()
  projects.disconnect(garden.id)
  projects.connect(garden.id, dir)
  projects.select(garden.id, ['app.ts'])
  assert.throws(queued, /changed/)
  s.patch('channels', garden.id, { archived: true })
  assert.throws(queued, /no longer available/)
  assert.deepEqual(s.all('jobs'), [])
})

test('a local reviewed HTTP handoff delivers only the edit once, keeps session history private and never writes files', async (t) => {
  const dir = folder(t)
  const path = join(dir, 'plan.ts')
  const original = 'export const title = "SELECTED_ONLY"\n'
  writeFileSync(path, original)
  writeFileSync(join(dir, 'other.ts'), 'export const ignored = "UNSELECTED_FILE"\n')
  const app = await appFixture(t, async function* () {
    yield JSON.stringify({
      summary: 'Review proposed title',
      files: [{ path: 'plan.ts', content: 'export const title = "New"\n' }],
    })
  })
  const url = await listen(app.server)
  const api = async <T>(path: string, body?: object, method = body ? 'POST' : 'GET', status = 200): Promise<T> => {
    const response = await fetch(url + '/api/' + path, {
      method,
      headers: { Origin: url, 'X-OpenDawn': '1', 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    })
    const result = await response.text()
    assert.equal(response.status, status, result)
    return JSON.parse(result)
  }
  const session = await api<Channel>('channels', { kind: 'session', title: 'Garden', path: dir })
  const other = await api<Channel>('channels', { kind: 'session', title: 'Coast' })
  const project = 'projects/' + session.id
  await api(project, { paths: ['plan.ts'] }, 'PUT')
  const s = app.store
  s.addMessage({ role: 'user', channel: mainId, text: 'REGULAR_CHAT_SECRET' })
  s.addMessage({ role: 'user', channel: other.id, text: 'OTHER_SESSION_SECRET' })
  s.addMessage({ role: 'user', channel: session.id, text: 'GARDEN_SESSION_HISTORY' })
  const card = await api<Message>('messages', {
    channel: mainId,
    text: 'Tell the Garden coding session to draft the ORIGINAL_INSTRUCTION.',
  })
  assert.equal(card.link?.type, 'handoff')
  assert.equal(s.all('messages').filter((m) => m.channel === session.id).length, 1)
  const preview = await api<ProjectHandoffContext>(project + '/context')
  assert.deepEqual(preview.selected, ['plan.ts'])
  assert.deepEqual(preview.model, s.settings.model)
  assert.equal(JSON.stringify(preview).includes(dir), false)
  assert.doesNotMatch(JSON.stringify(preview), /SELECTED_ONLY|UNSELECTED_FILE|SECRET|GARDEN_SESSION_HISTORY/)
  const compose: Compose = {
    channel: session.id,
    text: 'Update plan.ts with the EDITED_INSTRUCTION.',
    idempotencyKey: card.id,
    handoff: { message: card.id, guard: preview.guard },
  }
  await api('messages', { ...compose, channel: other.id }, 'POST', 409)
  await api('messages', { ...compose, idempotencyKey: randomUUID() }, 'POST', 409)
  await api('messages', { ...compose, quote: card.id }, 'POST', 400)
  writeFileSync(path, original + '// updated elsewhere\n')
  await api('messages', compose, 'POST', 409)
  assert.equal(app.calls.length, 0)
  assert.equal(s.all('messages').filter((m) => m.channel === session.id).length, 1)
  const refreshed = await api<ProjectHandoffContext>(project + '/context')
  compose.handoff!.guard = refreshed.guard
  const output = await api<Message>('messages', compose)
  await idle(s)
  const delivered = s.need('messages', card.id).link
  assert.ok(delivered?.type === 'handoff' && delivered.sent)
  const input = s.need('messages', delivered.sent)
  assert.equal(input.role, 'user')
  assert.equal(input.channel, session.id)
  assert.equal(input.text, compose.text)
  assert.equal(delivered.text, 'draft the ORIGINAL_INSTRUCTION.')
  assert.equal(output.channel, session.id)
  assert.equal((await api<Message>('messages', compose)).id, output.id)
  await api('messages', { ...compose, channel: other.id }, 'POST', 409)
  await api('messages', { ...compose, text: 'Replace the previous edit.' }, 'POST', 409)
  assert.equal(app.calls.length, 1)
  const sent = JSON.stringify(app.calls[0].messages)
  assert.match(sent, /GARDEN_SESSION_HISTORY/)
  assert.match(sent, /EDITED_INSTRUCTION/)
  assert.match(sent, /SELECTED_ONLY/)
  assert.doesNotMatch(sent, /REGULAR_CHAT_SECRET|OTHER_SESSION_SECRET|ORIGINAL_INSTRUCTION|UNSELECTED_FILE/)
  assert.ok(s.need('messages', output.id).projectReview)
  assert.equal(readFileSync(path, 'utf8'), original + '// updated elsewhere\n')
  assert.equal(JSON.stringify(s.need('messages', card.id)).includes('GARDEN_SESSION_HISTORY'), false)

  // A retry starts a fresh job. It cannot silently switch to a different
  // selection or lose the original review guard in a later generation.
  writeFileSync(path, original + '// changed since handoff\n')
  const retry = 'messages/' + output.id + '/retry'
  await api(retry, {}, 'POST', 409)
  assert.equal(app.calls.length, 1)
  writeFileSync(path, original + '// updated elsewhere\n')
  const repeated = await api<Message>(retry, {})
  await idle(s)
  assert.notEqual(repeated.id, output.id)
  assert.equal(s.need('messages', repeated.id).status, 'done')
  assert.equal(s.jobForMessage(repeated.id)?.handoffGuard, refreshed.guard)
  assert.equal(app.calls.length, 2)
  await api(project, { paths: ['other.ts'] }, 'PUT')
  await api('messages/' + repeated.id + '/retry', {}, 'POST', 409)
  assert.equal(app.calls.length, 2)
  assert.equal(readFileSync(path, 'utf8'), original + '// updated elsewhere\n')
})

test('a queued handoff stops before model access if a new file enters the session', async (t) => {
  const app = await appFixture(t)
  const { store, worker } = app
  const { projects } = worker
  const recipient = addChannel(store, 'session', 'Garden')
  const project = projects.connect(recipient.id)
  writeFileSync(join(project.path, 'draft.md'), 'Added after review')
  const card = enqueue(
    store,
    { channel: mainId, text: 'Ask the Garden coding session to explain the plan.' },
    { projects },
  )
  const { guard } = handoffContext(store, projects, recipient.id)
  const result = enqueue(
    store,
    {
      channel: recipient.id,
      text: 'Explain the plan.',
      handoff: { message: card.id, guard },
      idempotencyKey: card.id,
    },
    { projects },
  )
  assert.equal(store.need('messages', result.id).status, 'queued')
  projects.select(recipient.id, ['draft.md'])
  worker.kick()
  await idle(store)
  const stopped = store.need('messages', result.id)
  assert.equal(stopped.status, 'error')
  assert.match(stopped.error ?? stopped.text, /changed/)
  assert.equal(app.calls.length, 0)
  assert.deepEqual(projects.reviews(recipient.id), [])
})
