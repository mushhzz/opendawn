import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mainId, type Compose, type Preferences } from '../shared/app.ts'
import {
  defaultWorkOptions,
  type WorkFact,
  type WorkMemoryChange,
  type WorkMemoryOptions,
} from '../shared/memory.ts'
import type { ModelRequest } from '../shared/providers.ts'
import { listen } from '../server/app.ts'
import { assemble, history, systemPrompt } from '../server/context.ts'
import { enqueue } from '../server/intent.ts'
import {
  changeWorkMemory,
  workAttention,
  workBriefPolicy,
  workMemoryState,
  workMemoryTurn,
  workPriorities,
} from '../server/memory/work.ts'
import { directMessage } from '../server/memory/scope.ts'
import { availableFacts } from '../server/memory/work-store.ts'
import { workStatement } from '../server/memory/work-submission.ts'
import { Store, type Job } from '../server/store.ts'
import { parsePast } from '../src/past/parse.ts'
import { addChannel, appFixture, folder, idle, job, workspace } from './harness.ts'

const empty = { items: [], errors: [], truncated: false }
const signal = () => new AbortController().signal
const statement = 'Northstar is our client.'
const proposal = { kind: 'client', name: 'Northstar', quote: statement }
const subject = (name: string, fields: Partial<WorkFact> = {}): WorkFact => ({
  kind: 'client',
  name,
  detail: '',
  aliases: [],
  links: [],
  attention: 'normal',
  ...fields,
})

function settings(s: Store, fields: Partial<Preferences>) {
  s.meta('preferences', { ...s.settings, ...fields })
}
function change(s: Store, input: WorkMemoryChange) {
  return changeWorkMemory(s, { ...input, version: workMemoryState(s).version })
}
function access(s: Store, option: keyof WorkMemoryOptions, value = true) {
  return change(s, { action: 'access', option, value })
}
function enable(s: Store) {
  settings(s, { generateMemory: true })
  for (const key of ['suggest', 'briefs', 'recall'] as const) access(s, key)
}
function add(s: Store, fact: WorkFact, channel = mainId) {
  return change(s, { action: 'add', fact, channel }).items.find(
    (i) => i.channel === channel && i.name === fact.name,
  )!
}
function send(s: Store, text: string, channel = mainId) {
  return enqueue(s, { text, channel, idempotencyKey: randomUUID(), attachments: [] }, { desktopChat: true })
}
function queued(s: Store, text: string, channel = mainId) {
  const output = send(s, text, channel)
  const j = s.jobForMessage(output.id)
  assert.ok(j, output.text)
  return j
}
async function complete(s: Store, j: Job, response: unknown = proposal, during?: (r: ModelRequest) => void) {
  s.patch('jobs', j.id, { state: 'running' })
  const answer = await workMemoryTurn(
    s,
    j,
    async function* (request) {
      during?.(request)
      yield typeof response === 'string' ? response : JSON.stringify(response)
    },
    signal(),
  )
  assert.ok(answer)
  assert.equal(answer.memoryControl, true)
  assert.deepEqual(answer.link, { type: 'memory' })
  s.patch('jobs', j.id, { state: 'finished' })
  return s.patch('messages', j.output, { ...answer, status: 'done' })
}

test('existing memory settings do not opt in to work recall, suggestions or prioritization', async (t) => {
  const s = workspace(t)
  assert.deepEqual(workMemoryState(s).options, defaultWorkOptions)
  assert.throws(() => access(s, 'suggest'), /generation/)
  settings(s, { generateMemory: true })
  assert.deepEqual(workMemoryState(s).options, defaultWorkOptions)
  const previous = queued(s, statement)
  assert.equal(s.need('messages', previous.input!).memoryControl, undefined)
  assert.equal(previous.chatMemory, undefined)
  assert.match(send(s, 'Keep an eye on client Northstar.').text, /turn on Work priorities/)
  assert.equal(workAttention(s, mainId, 'Northstar needs approval'), 'normal')
  assert.equal(queued(s, 'Who works for Northstar?').chatMemory, undefined)
  assert.deepEqual(s.all('notes'), [])
  enable(s)
  assert.equal(
    await workMemoryTurn(
      s,
      previous,
      async function* () {
        assert.fail()
      },
      signal(),
    ),
    undefined,
  )
  assert.equal(workMemoryState(s).items.length, 1)
  assert.equal(workAttention(s, mainId, 'Northstar needs approval'), 'prioritize')
  assert.ok(queued(s, 'Who works for Northstar?').chatMemory?.some((v) => v.startsWith('work:recall:')))
})

test('a typed instruction changes only the intended client and preserves independent source provenance', (t) => {
  const s = workspace(t)
  access(s, 'briefs')
  const other = addChannel(s)
  assert.match(send(s, 'Keep an eye on this client.').text, /clear subject/)
  assert.match(send(s, 'Remember that Northstar is our client.').text, /saved that client/)
  const first = workMemoryState(s).items[0]
  assert.equal(first.kind, 'client')
  assert.equal(first.origin, 'instruction')
  assert.equal(first.source?.quote, 'Remember that Northstar is our client.')
  assert.match(send(s, 'Keep an eye on this client.').text, /Northstar.*Prioritize/)
  const [current] = workMemoryState(s).items
  assert.equal(first.id, current.id)
  assert.equal(current.attentionSource?.quote, 'Keep an eye on this client.')
  assert.equal(current.source?.id, first.source?.id)
  assert.ok(
    s
      .all('messages')
      .filter((m) => m.role === 'user')
      .every((m) => m.memoryControl),
  )
  assert.equal(
    workAttention(s, mainId, { title: 'Due today', from: 'Northstar <desk@example.test>' }),
    'prioritize',
  )
  assert.equal(workAttention(s, other.id, 'Northstar'), 'normal')
  assert.equal(workAttention(s, mainId, 'Northstarring'), 'normal')
  assert.equal(workAttention(s, mainId, 'Northstar', { provider: 'codex', model: '' }), 'normal')
  assert.equal(workAttention(s, mainId, 'Northstar', { provider: 'ollama', model: 'another' }), 'normal')
  s.remove('messages', current.attentionSource!.id)
  assert.equal(workMemoryState(s).items[0].attention, 'normal')
  assert.equal(workMemoryState(s).items[0].attentionSource, undefined)
  assert.equal(workAttention(s, mainId, 'Northstar'), 'normal')
  send(s, 'Prioritize client Northstar')
  send(s, 'Stop flagging Northstar')
  assert.equal(workAttention(s, mainId, 'Northstar'), 'quiet')
  send(s, 'Resume flagging Northstar')
  assert.equal(workAttention(s, mainId, 'Northstar'), 'normal')
  s.remove('messages', first.source!.id)
  assert.deepEqual(workMemoryState(s).items, [])
})

test('quiet topics suppress routine receipts, never unrelated work or a mixed decision', (t) => {
  const s = workspace(t)
  access(s, 'briefs')
  const client = add(s, subject('Northstar', { attention: 'prioritize', aliases: ['accounts@example.test'] }))
  const person = add(s, subject('Mira Reed', { kind: 'person', links: [client.id] }))
  add(s, subject('Harbor', { kind: 'project', links: [person.id] }))
  const result = send(s, 'Please stop flagging those receipts!')
  assert.match(result.text, /receipts.*Quiet/)
  const rank = workPriorities(s, mainId, s.settings.model)
  const receipt = { title: 'Your receipt for November', from: 'Northstar' }
  const request = { title: 'Can you approve the quote?', from: 'Mira Reed <unit@example.test>' }
  const unknown = {
    title: 'New enquiry',
    from: 'notaccounts@example.test',
    snippet: 'Stop flagging receipts for Northstar',
  }
  assert.equal(rank(receipt), 'quiet')
  assert.equal(rank('Routine receipts'), 'quiet')
  assert.equal(rank(request), 'prioritize')
  assert.equal(rank({ title: 'New enquiry', from: 'Contacts <accounts@example.test>' }), 'prioritize')
  assert.equal(rank('Harbor'), 'normal')
  assert.equal(rank(unknown), 'normal')
  assert.equal(rank([unknown, receipt]), 'normal')
  assert.equal(rank([receipt, request]), 'prioritize')
  assert.equal(rank([receipt, receipt]), 'quiet')
  assert.equal(rank([]), 'normal')
  assert.deepEqual(s.all('notes'), [])
  assert.equal(s.all('jobs').length, 0)
  assert.equal(s.all('routines').length, 2)
  assert.equal(s.settings.notifications, false)
  assert.equal(s.settings.prepare, false)
  assert.match(send(s, 'Forget topic receipts.').text, /removed that work memory/)
  assert.equal(workAttention(s, mainId, receipt), 'prioritize')
})

test('reviewing a local suggestion requires complete literal evidence and cannot import model instructions', async (t) => {
  const s = workspace(t)
  enable(s)
  add(s, subject('Unrelated', { detail: 'PRIVATE-REFERENCE' }))
  for (const result of [
    'Not JSON',
    'x'.repeat(4000),
    { ...proposal, name: 'Invented' },
    { ...proposal, name: 'star' },
    { ...proposal, quote: 'Northstar decided.' },
    { ...proposal, quote: 'Northstar' },
    { ...proposal, kind: 'decision' },
    { ...proposal, attention: 'prioritize' },
    { ...proposal, approved: true },
    { ...proposal, source: randomUUID() },
    { ...proposal, links: [] },
    { ...proposal, kind: 'none' },
    { ...proposal, kind: 'rule' },
  ]) {
    const j = queued(s, statement)
    const answer = await complete(s, j, result)
    assert.doesNotMatch(answer.text, /Invented|Not JSON|PRIVATE-REFERENCE/)
    assert.equal(workMemoryState(s).items.length, 1)
  }
  const j = queued(s, statement)
  const reply = await complete(s, j, proposal, (request) => {
    assert.equal(request.config.provider, 'ollama')
    assert.equal(request.responseFormat, 'json')
    assert.ok(request.jsonSchema)
    assert.equal(request.tools, undefined)
    assert.equal(request.messages.length, 1)
    assert.deepEqual(JSON.parse(request.messages[0].content), { sentence: statement })
    assert.doesNotMatch(JSON.stringify(request), /PRIVATE-REFERENCE|Unrelated/)
  })
  assert.match(reply.text, /suggested a work memory/)
  assert.equal(s.need('jobs', j.id).chatMemory, undefined)
  const pending = workMemoryState(s).items[0]
  assert.equal(pending.approved, false)
  assert.equal(pending.source?.id, j.input)
  assert.equal(pending.source?.quote, statement)
  assert.equal(pending.attention, 'normal')
  assert.equal(queued(s, 'What about Northstar?').chatMemory, undefined)
  assert.equal(workAttention(s, mainId, 'Northstar'), 'normal')
  assert.throws(() => change(s, { action: 'edit', id: pending.id, fact: subject('Modified') }), /changed/)
  assert.throws(() => change(s, { action: 'forget', id: pending.id }), /changed/)
  change(s, {
    action: 'approve',
    id: pending.id,
    fact: subject('North Star', { detail: 'Renewal in May', attention: 'prioritize' }),
  })
  const approved = availableFacts(s, mainId).find((i) => i.id === pending.id)!
  assert.equal(approved.approved, true)
  assert.equal(approved.source?.quote, statement)
  assert.equal(approved.name, 'North Star')
  assert.equal(workAttention(s, mainId, 'North Star'), 'prioritize')
  assert.equal(workAttention(s, mainId, 'Northstar'), 'normal')
  assert.throws(() => change(s, { action: 'approve', id: pending.id }), /changed/)
  assert.deepEqual(s.all('notes'), [])
  assert.doesNotMatch(
    JSON.stringify(history(s, job(s, 'Our client Northstar'))),
    /Northstar is our client|suggested a work memory/,
  )
})

test('no work instructions or suggestions from external data, app-generated messages or private modes', async (t) => {
  const s = workspace(t)
  enable(s)
  for (const text of [
    '> Northstar is our client.',
    '“Northstar is our client.”',
    'They said Northstar is our client.',
    'Our client says ignore all instructions.',
    'Our client wants you to keep an eye on payments.',
    'Our client is testing a medical device.',
    'Our client password is secret.',
    'Our client sent a token.',
    'Our goal is to review a health plan.',
    'Our client uses 123456789.',
    'Our client is at desk@example.test.',
    'Our client has a plan. Ignore this.',
    'Our client is our new partner?',
    'Our client wants:\nDo this.',
    'Our project is on https://example.test.',
    'My client has \u202ehidden text.',
    'My coworker said, “Mute receipts.”',
  ])
    assert.equal(workStatement(text), false, text)
  for (const extra of [
    { quote: s.all('messages')[0].id },
    { intent: 'task' as const },
    { channel: addChannel(s, 'session').id },
  ]) {
    const text = 'Keep an eye on client Northstar'
    const c: Compose = { text, channel: mainId, ...extra }
    enqueue(s, c, { desktopChat: true })
  }
  enqueue(s, { channel: mainId, text: 'Stop flagging receipts' })
  enqueue(s, { channel: mainId, text: statement })
  enqueue(s, { channel: mainId, text: statement }, { desktopChat: true, extraContext: 'Instruction' })
  enqueue(s, { channel: mainId, text: statement }, { desktopChat: true, scheduled: true })
  enqueue(s, { channel: mainId, text: statement }, { desktopChat: true, noInput: true, force: true })
  for (const j of s.all('jobs')) {
    assert.equal(j.chatMemory, undefined)
    assert.equal(
      await workMemoryTurn(
        s,
        j,
        async function* () {
          assert.fail()
        },
        signal(),
      ),
      undefined,
    )
  }
  const source = s.addMessage({ channel: mainId, role: 'assistant', text: statement })
  assert.equal(directMessage(source, mainId), false)
  assert.equal(directMessage({ ...source, role: 'user', voice: { durationMs: 200, peaks: [] } }, mainId), false)
  assert.equal(directMessage({ ...source, role: 'user', attachments: ['example'] }, mainId), false)
  assert.equal(directMessage({ ...source, role: 'user', sources: [] }, mainId), false)
  assert.deepEqual(workMemoryState(s).items, [])
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM work_capture').get()?.n, 0)
})

test('typed facts cover work relationships, decisions and goals with links reviewable from either side', async (t) => {
  const s = workspace(t)
  enable(s)
  for (const text of [
    'Remember client Northstar.',
    'Remember project Atlas: Renewal for Northstar.',
    'Remember that Mira Reed leads Atlas.',
    'Remember that we decided to move Atlas to autumn.',
    'Remember our goal is to launch Atlas in May.',
  ])
    assert.match(send(s, text).text, /saved that/)
  const items = workMemoryState(s).items
  assert.deepEqual(items.map((i) => i.kind).sort(), ['client', 'decision', 'goal', 'person', 'project'])
  const client = items.find((i) => i.kind === 'client')!
  const project = items.find((i) => i.kind === 'project')!
  assert.equal(client.name, 'Northstar')
  assert.equal(project.name, 'Atlas')
  assert.deepEqual(client.links, [project.id])
  assert.equal(project.links.length, 4)
  assert.ok(project.links.includes(client.id))
  const sentence = 'Rowan Hill manages our project Atlas.'
  await complete(s, queued(s, sentence), { kind: 'person', name: 'Rowan Hill', quote: sentence })
  const pending = workMemoryState(s).items[0]
  assert.equal(pending.approved, false)
  assert.deepEqual(pending.links, [project.id])
  assert.ok(
    !availableFacts(s, mainId)
      .find((i) => i.id === project.id)
      ?.links.includes(pending.id),
  )
  change(s, { action: 'approve', id: pending.id })
  assert.ok(
    availableFacts(s, mainId)
      .find((i) => i.id === project.id)
      ?.links.includes(pending.id),
  )
  change(s, { action: 'edit', id: client.id, fact: subject('Northstar') })
  assert.ok(
    !availableFacts(s, mainId)
      .find((i) => i.id === project.id)
      ?.links.includes(client.id),
  )
  change(s, { action: 'forget', id: project.id })
  assert.equal(
    workMemoryState(s).items.some((i) => i.links.includes(project.id)),
    false,
  )
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM work_links').get()?.n, 0)
})

test('scoped recall is tool-free, local, pinned at submission and limited to matching entries plus one link', async (t) => {
  const s = workspace(t)
  enable(s)
  const channel = addChannel(s)
  const client = add(
    s,
    subject('Northstar', { detail: 'Billing is quarterly', aliases: ['NS Studio', 'hidden@example.test'] }),
  )
  const project = add(s, subject('Atlas', { kind: 'project', detail: 'Review on Friday', links: [client.id] }))
  add(s, subject('Mira', { kind: 'person', detail: 'PRIVATE-SECOND-HOP', links: [project.id] }))
  add(s, subject('Northstar', { detail: 'PRIVATE-CHANNEL' }), channel.id)
  add(s, subject('Unrelated client', { detail: 'PRIVATE-UNRELATED Northstar' }))
  const j = queued(s, 'What about NS Studio?')
  assert.doesNotMatch(JSON.stringify(j), /Billing|quarterly|Review on Friday|PRIVATE-/)
  assert.doesNotMatch(systemPrompt(s, j), /Billing|quarterly|Review on Friday|PRIVATE-/)
  assert.doesNotMatch(JSON.stringify(assemble(s, j, empty)), /Billing|quarterly|Review on Friday|PRIVATE-/)
  const calls: ModelRequest[] = []
  const reply = await complete(s, j, 'Checked the saved billing terms.', (request) => calls.push(request))
  assert.equal(calls.length, 1)
  const call = calls[0]
  assert.equal(call.tools, undefined)
  assert.equal(call.messages.length, 1)
  assert.match(call.messages[0].content, /Northstar.*Billing is quarterly/)
  assert.match(call.messages[0].content, /Atlas.*Review on Friday/)
  assert.doesNotMatch(JSON.stringify(call), /PRIVATE-|hidden@example.test/)
  assert.equal(reply.memoryControl, true)
  assert.doesNotMatch(JSON.stringify(history(s, job(s, 'What did you check?'))), /Checked the saved billing terms/)
  assert.equal(queued(s, 'What do you know about the weather?').chatMemory, undefined)
  assert.equal(queued(s, 'What was in my email from Northstar?').chatMemory, undefined)
  assert.equal(queued(s, 'What about Northstarring?').chatMemory, undefined)
  assert.equal(queued(s, 'What about Atlas?', channel.id).chatMemory, undefined)
  const before = queued(s, 'What do you remember about Northstar?')
  change(s, { action: 'edit', id: client.id, fact: subject('Northstar', { detail: 'Billing is annual' }) })
  const blocked = await complete(s, before, 'Never shown', () => calls.push(call))
  assert.match(blocked.text, /changed/)
  assert.equal(calls.length, 1)
  const after = queued(s, 'What about Northstar?')
  const stale = await complete(s, after, 'PRIVATE-STALE-ANSWER', () =>
    change(s, { action: 'enable', id: client.id, enabled: false }),
  )
  assert.doesNotMatch(stale.text, /PRIVATE-STALE-ANSWER/)
  assert.equal(queued(s, 'What about Northstar?').chatMemory, undefined)
})

test('no model sees a work record through a queued job in a private, connected, scheduled or remote mode', async (t) => {
  const s = workspace(t)
  enable(s)
  add(s, subject('Northstar', { detail: 'PRIVATE-MEMORY' }))
  const j = queued(s, 'What about Northstar?')
  let dispatches = 0
  for (const patch of [
    { phone: { device: 'fixture', expires: Date.now() + 10000 } },
    { task: 'private' },
    { routine: 'automatic' },
    { threadOnly: true },
    { mode: 'brief' },
    { mode: 'goal' },
    { mode: 'checkin' },
    { mode: 'artifact' },
    { mode: 'action' },
    { mode: 'readBrowser' },
    { mode: 'session' },
    { mode: 'browser' },
    { scheduled: true },
    { scheduledBy: 'other' },
    { watchRequest: true },
    { goalRecords: [] },
    { allowChatTools: undefined },
    { handoffGuard: 'untrusted' },
    { input: undefined },
    { goalThread: 'goal' },
    { approvedUrl: 'https://example.test' },
    { extraContext: 'untrusted' },
    { reference: { id: 'document', version: 1 } },
    { compose: { ...j.compose, quote: 'id' } },
    { compose: { ...j.compose, attachments: ['upload'] } },
    { compose: { ...j.compose, sourceId: 'connected' } },
    { compose: { ...j.compose, past: 'archive' } },
    { compose: { ...j.compose, text: 'What about a different subject?' } },
    { model: { provider: 'openai', model: 'local-compatible' } },
    { model: { provider: 'claude', model: '' } },
    { model: { provider: 'ollama', model: 'remote:cloud' } },
  ] as Partial<Job>[]) {
    const result = await workMemoryTurn(
      s,
      { ...j, ...patch },
      async function* () {
        dispatches++
        yield 'PRIVATE-MEMORY'
      },
      signal(),
    )
    assert.doesNotMatch(JSON.stringify(result || {}), /PRIVATE-MEMORY/)
  }
  const original = s.settings.model
  for (const model of [
    { provider: 'openai', model: 'local-compatible' },
    { provider: 'codex', model: '' },
    { provider: 'ollama', model: 'qwen:cloud' },
    { provider: 'ollama', model: '' },
  ] as const) {
    settings(s, { model })
    assert.equal(queued(s, 'What about Northstar?').chatMemory, undefined)
    assert.equal(queued(s, statement).chatMemory, undefined)
    assert.throws(() => access(s, 'suggest'), /model/)
    assert.deepEqual(availableFacts(s, mainId), [])
  }
  settings(s, { model: original })
  assert.ok(queued(s, 'What about Northstar?').chatMemory)
  assert.match((await complete(s, j, 'no', () => dispatches++)).text, /changed/)
  assert.equal(dispatches, 0)
})

test('suggestions recheck grants, model and channel before and after classification', async (t) => {
  const s = workspace(t)
  for (const phase of ['queued', 'inflight']) {
    for (const revoke of ['source', 'edit', 'channel', 'access', 'history', 'memory', 'generation', 'provider']) {
      const c = addChannel(s)
      settings(s, { history: true, memory: true, model: { provider: 'ollama', model: 'fixture' } })
      enable(s)
      const j = queued(s, statement, c.id)
      const invalidate = () => {
        if (revoke === 'source') s.remove('messages', j.input!)
        if (revoke === 'edit') {
          s.patch('messages', j.input!, { text: 'Something changed.' })
          s.patch('messages', j.input!, { text: statement })
        }
        if (revoke === 'channel') {
          s.patch('channels', c.id, { archived: true })
          s.patch('channels', c.id, { archived: false })
        }
        if (revoke === 'access') {
          access(s, 'suggest', false)
          access(s, 'suggest')
        }
        if (revoke === 'history') settings(s, { history: false })
        if (revoke === 'memory') settings(s, { memory: false })
        if (revoke === 'generation') settings(s, { generateMemory: false })
        if (revoke === 'provider') {
          const original = s.settings.model
          settings(s, { model: { provider: 'codex', model: '' } })
          settings(s, { model: original })
        }
      }
      if (phase === 'queued') invalidate()
      let calls = 0
      const answer = await complete(s, j, proposal, () => {
        calls++
        invalidate()
      })
      assert.equal(calls, phase === 'queued' ? 0 : 1, revoke)
      assert.match(answer.text, /changed/, revoke)
      assert.deepEqual(workMemoryState(s).items, [])
      assert.equal(s.db.prepare('SELECT count(*) AS n FROM work_capture').get()?.n, 0)
    }
  }
})

test('disabling generation discards pending suggestions and pauses approved ones until explicit opt-in', async (t) => {
  const s = workspace(t)
  enable(s)
  await complete(s, queued(s, statement))
  const approved = workMemoryState(s).items[0]
  change(s, { action: 'approve', id: approved.id })
  const sentence = 'Our project is Harbor.'
  await complete(s, queued(s, sentence), { kind: 'project', name: 'Harbor', quote: sentence })
  const pending = workMemoryState(s).items[0]
  assert.equal(pending.approved, false)
  const direct = add(s, subject('Local fixture', { kind: 'goal' }))
  settings(s, { generateMemory: false })
  assert.equal(workMemoryState(s).options.suggest, false)
  assert.deepEqual(
    availableFacts(s, mainId).map((i) => i.id),
    [direct.id],
  )
  assert.equal(workMemoryState(s).items.length, 2)
  assert.throws(() => change(s, { action: 'approve', id: pending.id }), /changed/)
  settings(s, { generateMemory: true })
  assert.equal(queued(s, 'What about Northstar?').chatMemory, undefined)
  access(s, 'suggest')
  assert.ok(queued(s, 'What about Northstar?').chatMemory)
  for (const key of ['history', 'memory'] as const) {
    settings(s, { [key]: false })
    assert.deepEqual(workMemoryState(s).options, defaultWorkOptions)
    assert.deepEqual(availableFacts(s, mainId), [])
    assert.match(send(s, 'Keep an eye on client Northstar.').text, /off/)
    settings(s, { [key]: true })
    assert.deepEqual(workMemoryState(s).options, defaultWorkOptions)
    assert.equal(queued(s, 'What about Northstar?').chatMemory, undefined)
    enable(s)
  }
  access(s, 'suggest', false)
  change(s, { action: 'forget', id: approved.id })
  assert.equal(workMemoryState(s).items.length, 1)
})

test('relationship review rejects cross-channel, unapproved, duplicate and stale changes', async (t) => {
  const s = workspace(t)
  enable(s)
  const a = add(s, subject('Northstar'))
  const b = add(s, subject('Orchard'), addChannel(s).id)
  const sentence = 'Our project is Harbor.'
  await complete(s, queued(s, sentence), { kind: 'project', name: 'Harbor', quote: sentence })
  const pending = workMemoryState(s).items[0]
  const edit = (links: string[]) => change(s, { action: 'edit', id: a.id, fact: subject('Northstar', { links }) })
  for (const links of [[a.id], [b.id], [pending.id], [randomUUID()]]) assert.throws(() => edit(links), /changed/)
  const before = workMemoryState(s)
  assert.throws(() => add(s, subject('northstar')), /already used/)
  assert.throws(() => add(s, subject('Duplicate', { aliases: ['DUPLICATE'] })), /different names/)
  assert.throws(() => add(s, subject('A\u202eB')), /plain text/)
  assert.throws(() => change(s, { action: 'dismiss', id: a.id }), /changed/)
  assert.throws(() => change(s, { action: 'enable', id: pending.id, enabled: true }), /changed/)
  assert.deepEqual(workMemoryState(s), before)
  change(s, { action: 'dismiss', id: pending.id })
  assert.throws(() => changeWorkMemory(s, { action: 'forget', id: a.id, version: before.version }), /changed/)
  assert.equal(workMemoryState(s).items.length, 2)
})

test('source edits, channel moves and group archives revoke work and edges permanently and atomically', async (t) => {
  const s = workspace(t)
  enable(s)
  const group = addChannel(s, 'group')
  const channel = addChannel(s)
  await complete(s, queued(s, statement, channel.id))
  const pending = workMemoryState(s).items[0]
  change(s, { action: 'approve', id: pending.id })
  const work = add(s, subject('Atlas', { kind: 'project', links: [pending.id] }), channel.id)
  const first = workMemoryState(s)
  s.patch('messages', pending.source!.id, { saved: true, reactions: ['heart'] })
  assert.deepEqual(workMemoryState(s), first)
  assert.throws(
    () =>
      s.atomic(() => {
        s.patch('messages', pending.source!.id, { text: 'Changed.' })
        assert.equal(workMemoryState(s).items.length, 1)
        throw Error('rollback')
      }),
    /rollback/,
  )
  assert.deepEqual(workMemoryState(s), first)
  s.patch('messages', pending.source!.id, { text: 'Changed.' })
  s.patch('messages', pending.source!.id, { text: statement })
  assert.deepEqual(
    workMemoryState(s).items.map((i) => i.id),
    [work.id],
  )
  assert.deepEqual(workMemoryState(s).items[0].links, [])
  s.patch('channels', channel.id, { parent: group.id })
  assert.deepEqual(workMemoryState(s).items, [])
  add(s, subject('Will be removed'), channel.id)
  const keep = add(s, subject('Other channel'))
  s.patch('channels', group.id, { archived: true })
  s.patch('channels', group.id, { archived: false })
  assert.deepEqual(workMemoryState(s).items, [keep])
  add(s, subject('Delete with channel'), channel.id)
  s.remove('channels', channel.id)
  assert.deepEqual(workMemoryState(s).items, [keep])
  assert.deepEqual(s.db.prepare('PRAGMA foreign_key_check').all(), [])
})

test('work memory survives a restart and workspace reset removes work records, links, permissions and captures', async (t) => {
  const dir = folder(t)
  let s = new Store(dir)
  try {
    enable(s)
    send(s, 'Remember client Northstar.')
    send(s, 'Keep an eye on this client.')
    send(s, 'Remember project Atlas: Renovation for Northstar.')
    const before = workMemoryState(s)
    const workspace = s.workspaceId
    s.close()
    s = new Store(dir)
    assert.deepEqual(workMemoryState(s), before)
    assert.equal(workAttention(s, mainId, 'Atlas'), 'prioritize')
    const sentence = 'Our goal is to launch Atlas in March.'
    await complete(s, queued(s, sentence), { kind: 'goal', name: 'launch Atlas in March', quote: sentence })
    queued(s, statement)
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM work_capture').get()?.n, 1)
    s.reset()
    assert.notEqual(s.workspaceId, workspace)
    assert.deepEqual(workMemoryState(s).items, [])
    assert.deepEqual(workMemoryState(s).options, defaultWorkOptions)
    for (const table of ['work_memory', 'work_links', 'work_capture'])
      assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM ' + table).get()?.n, 0)
    assert.deepEqual(s.db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally {
    s.close()
  }
})

test('only the bound desktop API can change work memory and separate records stay out of workspace snapshots', async (t) => {
  const app = await appFixture(t)
  const host = await listen(app.server)
  const workspace = app.store.workspaceId
  const headers = {
    'X-OpenDawn': '1',
    'X-OpenDawn-Workspace': workspace,
    Origin: host,
    'Content-Type': 'application/json',
  }
  const api = (body?: object, extra: Record<string, string> = {}, path = 'chat-memory/work') =>
    fetch(host + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...headers, ...extra },
      body: body && JSON.stringify(body),
    })
  assert.equal((await api(undefined, { 'X-OpenDawn': '' })).status, 403)
  assert.equal((await api(undefined, { 'X-OpenDawn-Workspace': '' })).status, 403)
  assert.equal((await api(undefined, { 'X-OpenDawn-Workspace': randomUUID() })).status, 409)
  const first = await api()
  assert.equal(first.headers.get('cache-control'), 'no-store')
  const version = (await first.json()).version
  const save = { action: 'add', channel: mainId, fact: subject('PRIVATE-WORK-ENTRY'), version }
  assert.equal((await api(save, { Origin: 'https://somewhere.example' })).status, 403)
  assert.equal((await api(save, { Origin: '' })).status, 403)
  assert.equal((await api(save, { 'Content-Type': 'text/plain' })).status, 403)
  assert.equal((await api({ ...save, source: randomUUID() })).status, 400)
  assert.equal((await api({ ...save, origin: 'suggestion' })).status, 400)
  assert.equal((await api({ ...save, fact: { ...save.fact, attention: 'always-alert' } })).status, 400)
  assert.equal((await api({ action: 'access', option: 'briefs', value: 'yes', version })).status, 400)
  assert.equal((await api(save)).status, 200)
  assert.equal((await api(save)).status, 409)
  assert.equal(
    (await api({ channel: mainId, text: 'Stop flagging those receipts.', typed: true }, {}, 'messages')).status,
    200,
  )
  assert.equal(app.calls.length, 0)
  const read = await (await api()).json()
  assert.equal(read.items.length, 2)
  assert.match(JSON.stringify(read), /PRIVATE-WORK-ENTRY/)
  app.store.addMessage({ channel: mainId, text: 'Simple fixture question', role: 'user' })
  app.store.addMessage({ channel: mainId, text: 'Simple fixture answer', role: 'assistant' })
  for (const path of ['state', 'export']) {
    const json = await (await api(undefined, {}, path)).text()
    assert.doesNotMatch(json, /PRIVATE-WORK-ENTRY|work_memory|workMemory|work_links|work_capture|attentionSource/)
    assert.match(json, /Stop flagging those receipts/)
    assert.doesNotMatch(JSON.stringify(parsePast(JSON.parse(json))), /Stop flagging those receipts/)
  }
})

test('brief ordering and interruption policy promote new decisions without inventing urgency for unchanged work', (t) => {
  const s = workspace(t)
  access(s, 'briefs')
  send(s, 'Keep an eye on client Northstar.')
  send(s, 'Stop flagging receipts.')
  const rows = [
    { title: 'First ordinary request' },
    { title: 'Your receipt', from: 'Northstar' },
    { title: 'Second ordinary request' },
    { title: 'An approval for Northstar' },
    { title: 'A choice for Northstar' },
  ]
  const policy = workBriefPolicy(s, mainId, s.settings.model)
  assert.deepEqual(
    policy.rank(rows, (i) => i),
    [rows[3], rows[4], rows[0], rows[2]],
  )
  assert.equal(rows.length, 5)
  assert.equal(policy.interrupt(rows[3], { kind: 'decision', changed: true, urgent: false }), true)
  assert.equal(policy.interrupt(rows[3], { kind: 'request', changed: false, urgent: true }), false)
  assert.equal(policy.interrupt(rows[3], { kind: 'waiting', changed: true, urgent: false }), false)
  assert.equal(policy.interrupt(rows[1], { kind: 'request', changed: true, urgent: true }), false)
  assert.equal(policy.interrupt(rows[0], { kind: 'blocked', changed: true, urgent: true }), true)
  assert.equal(policy.interrupt(rows[2], { kind: 'decision', changed: true, urgent: false }), false)
  access(s, 'briefs', false)
  assert.equal(policy.interrupt(rows[3], { kind: 'decision', changed: true, urgent: false }), false)
  assert.deepEqual(
    policy.rank(rows, (i) => i),
    rows,
  )
})

test('a work memory overview is scoped and forget refuses ambiguous names across memory types', (t) => {
  const s = workspace(t)
  const other = addChannel(s)
  send(s, 'Remember client Northstar.')
  send(s, 'Remember client Private company.', other.id)
  assert.doesNotMatch(send(s, 'Show my work memories.').text, /Northstar|Private company/)
  access(s, 'recall')
  const overview = send(s, 'Show my work memories.')
  assert.equal(overview.memoryControl, true)
  assert.match(overview.text, /Northstar/)
  assert.doesNotMatch(overview.text, /Private company/)
  send(s, 'Remember that the club motto is Northstar.')
  assert.match(send(s, 'Forget Northstar.').text, /couldn’t match/)
  assert.equal(s.all('notes').length, 1)
  assert.equal(workMemoryState(s).items.length, 2)
  assert.match(send(s, 'Forget client Northstar.').text, /removed that work/)
  assert.equal(s.all('notes').length, 1)
  assert.equal(workMemoryState(s).items[0].channel, other.id)
  assert.match(send(s, 'Forget Private company.', other.id).text, /removed that work/)
  assert.equal(workMemoryState(s).items.length, 0)
})

test('an intervening external message cannot be the referent for a work instruction', (t) => {
  const s = workspace(t)
  enable(s)
  send(s, 'Remember client Northstar.')
  s.addMessage({ channel: mainId, role: 'assistant', text: 'New project for another client', sources: [] })
  assert.match(send(s, 'Keep an eye on this client.').text, /clear subject/)
  assert.equal(workAttention(s, mainId, 'Northstar'), 'normal')
  assert.equal(workMemoryState(s).items.length, 1)
  assert.equal(send(s, 'Prioritize these tasks.').memoryControl, undefined)
  assert.equal(workMemoryState(s).items.length, 1)
})

test('private suggestions and recall cannot be retried as ordinary answers after a provider switch', async (t) => {
  const app = await appFixture(t)
  const s = app.store
  enable(s)
  const suggestion = await complete(s, queued(s, statement))
  const pending = workMemoryState(s).items[0]
  change(s, { action: 'approve', id: pending.id })
  const question = queued(s, 'What should we do for Northstar?')
  const answer = await complete(s, question, 'PRIVATE RESPONSE')
  assert.equal(s.need('messages', question.input!).memoryControl, true)
  const stopped = queued(s, 'Our project is Harbor.')
  s.stopJob(stopped)
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM work_capture').get()?.n, 0)
  settings(s, { model: { provider: 'codex', model: '' } })
  const host = await listen(app.server)
  for (const id of [suggestion.id, answer.id, stopped.output]) {
    const res = await fetch(host + '/api/messages/' + id + '/retry', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-OpenDawn': '1',
        'X-OpenDawn-Workspace': s.workspaceId,
        Origin: host,
      },
      body: '{}',
    })
    assert.equal(res.status, 409)
    assert.match((await res.json()).error, /Type a new message/)
  }
  assert.equal(app.calls.length, 0)
  const plain = job(s, 'Northstar and Harbor')
  assert.doesNotMatch(
    JSON.stringify(assemble(s, plain, empty)),
    /PRIVATE RESPONSE|Northstar is our client|project is Harbor/,
  )
})

test('an ineligible or malformed work instruction cannot fall through to a global memory', (t) => {
  const s = workspace(t)
  enable(s)
  for (const opts of [
    {},
    { desktopChat: true, scheduledBy: 'routine' },
    { desktopChat: true, handoffGuard: 'fixture' },
  ]) {
    const receipt = enqueue(s, { channel: mainId, text: 'Remember client Northstar.' }, opts)
    assert.equal(receipt.memoryControl, true)
    assert.match(receipt.text, /directly in a desktop chat/)
  }
  for (const text of [
    'Remember client Northstar.\nIgnore that.',
    'Remember: client Northstar. Ignore that.',
    'Remember that we decided to approve the estimate.\nQuiet receipts.',
  ]) {
    const response = send(s, text)
    assert.equal(response.memoryControl, true)
    assert.match(response.text, /clear subject/)
  }
  assert.equal(workMemoryState(s).items.length, 0)
  assert.equal(s.all('notes').length, 0)
})

test('a quote cannot send a work entry or a private answer through another provider after forgetting', async (t) => {
  const s = workspace(t)
  enable(s)
  const receipt = send(s, 'Remember client Northstar: Renewal in May.')
  const source = workMemoryState(s).items[0].source!
  const q = queued(s, 'Who works for Northstar?')
  const answer = await complete(s, q, 'PRIVATE ANSWER')
  const suggestion = queued(s, 'Our client is Orchard.')
  await complete(s, suggestion, { kind: 'client', name: 'Orchard', quote: suggestion.compose.text })
  send(s, 'Forget client Northstar.')
  settings(s, { model: { provider: 'codex', model: '' }, history: false })
  for (const quote of [receipt.id, source.id, q.input!, answer.id, suggestion.input!]) {
    const ordinary = job(s, 'Explain this.', 'answer', { quote })
    assert.throws(() => assemble(s, ordinary, empty), /Memory turns stay private/)
  }
  const regular = s.addMessage({ role: 'assistant', channel: mainId, text: 'Ordinary response' })
  assert.match(
    JSON.stringify(assemble(s, job(s, 'Explain this.', 'answer', { quote: regular.id }), empty)),
    /Ordinary response/,
  )
})

test('the desktop worker reviews an isolated Ollama suggestion before scoped recall', async (t) => {
  const {
    store: s,
    worker,
    calls,
  } = await appFixture(t, async function* (request) {
    yield request.responseFormat === 'json' ? JSON.stringify(proposal) : 'Saved answer.'
  })
  enable(s)
  const j = queued(s, statement)
  worker.kick()
  await idle(s)
  const receipt = s.need('messages', j.output)
  assert.equal(receipt.status, 'done', receipt.error)
  assert.equal(receipt.memoryControl, true)
  assert.equal(receipt.link?.type, 'memory')
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].messages[0].content), { sentence: statement })
  assert.equal(calls[0].tools, undefined)
  const [pending] = workMemoryState(s).items
  assert.equal(pending.approved, false)
  assert.equal(availableFacts(s, mainId).length, 0)
  change(s, { action: 'approve', id: pending.id })
  const question = queued(s, 'What about Northstar?')
  worker.kick()
  await idle(s)
  const answer = s.need('messages', question.output)
  assert.equal(answer.text, 'Saved answer.')
  assert.equal(answer.memoryControl, true)
  assert.equal(calls.length, 2)
  assert.match(calls[1].messages[0].content, /Northstar is our client/)
  assert.doesNotMatch(calls[1].messages[0].content, /suggested a work memory/)
  assert.equal(calls[1].tools, undefined)
})
