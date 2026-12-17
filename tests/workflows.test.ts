import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import express, { type Request, type Response } from 'express'
import { addChannel, folder, workspace } from './harness.ts'
import { mainId as channel, type Compose, type Message } from '../shared/app.ts'
import { freshStep } from '../shared/goals.ts'
import {
  workflowInputs,
  fillWorkflow,
  workflowProblem,
  workflowRunProblem,
  privateWorkflowText,
  type WorkflowDraft,
} from '../shared/workflows.ts'
import { makeWorkflowInput, workflowExamples } from '../src/workflows/examples.ts'
import { AppError, Store } from '../server/store.ts'
import { enqueue } from '../server/intent.ts'
import { loadGoal, runCommand } from '../server/goals/state.ts'
import { runGoal } from '../server/goals/execute.ts'
import type { Worker, Stream } from '../server/worker.ts'
import { workflowShortcut } from '../server/workflows/chat.ts'
import { prepareWorkflow, registerWorkflows } from '../server/workflows/index.ts'
import { createWorkflowStorage, saveWorkflow, deleteWorkflow, listWorkflows } from '../server/workflows/store.ts'

const draft: WorkflowDraft = {
  name: 'Weekly update',
  steps: [
    { kind: 'analysis', instruction: 'Identify the decisions for {{Client}} in {{week}}.' },
    { kind: 'email', instruction: 'Draft an email about {{client}} using those decisions.' },
  ],
}
const save = (s: Store) => saveWorkflow(s, { channel, ...draft })
const run = () => ({ channel, revision: 1, values: ['North garden', 'March'], idempotencyKey: randomUUID() })

test('only selected, visible request text or goal instructions are available to teach', (t) => {
  const s = workspace(t)
  const other = addChannel(s)
  const raw = (extra: Partial<Message>) =>
    s.addMessage({ channel, role: 'user', text: 'Excluded information', ...extra })
  const selected = raw({ text: 'Compare two garden plans.' })
  for (const extra of [
    { channel: other.id },
    { role: 'assistant' },
    { status: 'writing' },
    { internal: true },
    { voice: { durationMs: 15, peaks: [] } },
    { attachments: ['file'] },
    { quote: 'private' },
    { memoryControl: true },
    { browser: 'local' },
    { past: [] },
    { command: true },
    { task: 'deleted' },
    { text: 'password = fixture' },
    { text: 'Read https://example.org' },
    { text: 'x'.repeat(521) },
  ] satisfies Partial<Message>[])
    raw(extra)
  const message = enqueue(s, { channel, text: 'Write a memo for Acme and create a spreadsheet for Acme.' })
  assert.equal(message.plan?.length, 2)
  const user = s.need('tasks', message.plan![0]).objective!
  const [{ kind }] = s.all('tasks').filter((t) => t.objective === user)
  assert.equal(kind, 'document')
  s.patch('tasks', message.plan![1], {
    summary: 'Hidden output',
    userNote: 'Private note',
    steps: [{ text: 'Hidden step', at: 1 }],
  })
  const goal = enqueue(s, { channel, intent: 'goal', text: 'Goal text is separate.' })
  const card = goal.goal!
  s.patch('messages', goal.id, {
    status: 'done',
    text: 'Assistant commentary',
    webSources: [{ title: 'Browser reference', url: 'https://example.org' }],
    goal: {
      ...card,
      phase: 'complete',
      instructions: ['private steering'],
      connections: [{ id: 'abc', name: 'private connection', createdAt: 'yesterday' }],
      steps: [
        freshStep({ kind: 'sources', instruction: 'Private search terms' }),
        freshStep({ kind: 'web', instruction: 'Private page' }),
        {
          ...freshStep({ kind: 'document', instruction: 'Write a concise memo.' }),
          result: 'Private result',
          note: 'Private notes',
          approval: 'prior approval',
          artifact: 'old file',
        },
        freshStep({ kind: 'analysis', instruction: 'Review api_key = fixture' }),
        freshStep({ kind: 'check', instruction: 'Internal prompt' }),
      ],
    },
  })
  const examples = workflowExamples(channel, { messages: s.all('messages'), tasks: s.all('tasks') })
  assert.deepEqual(examples, [
    { id: selected.id, source: 'Request', steps: [{ kind: 'analysis', instruction: selected.text }] },
    {
      id: user,
      source: 'Related tasks',
      steps: [
        { kind: 'document', instruction: 'Write a memo for Acme' },
        { kind: 'sheet', instruction: 'create a spreadsheet for Acme' },
      ],
    },
    { id: goal.id, source: 'Goal', steps: [{ kind: 'document', instruction: 'Write a concise memo.' }] },
  ])
  assert.deepEqual(workflowExamples(other.id, { messages: [selected], tasks: s.all('tasks') }), [])
})

test('the editor converts literal phrases into named inputs, once per run and never recursively', () => {
  const before = [
    { kind: 'analysis' as const, instruction: 'Review Acme $&. Existing {{Acme}}.' },
    { kind: 'document' as const, instruction: 'Write a memo for Acme.' },
  ]
  const result = makeWorkflowInput(before, 'Acme', 'Client')!
  assert.equal(result.count, 2)
  assert.equal(result.steps[0].instruction, 'Review {{Client}} $&. Existing {{Acme}}.')
  assert.equal(before[1].instruction, 'Write a memo for Acme.')
  assert.equal(makeWorkflowInput(result.steps, 'Client', 'Other'), undefined)
  assert.equal(makeWorkflowInput(before, 'Acme', 'client.name'), undefined)
  assert.equal(makeWorkflowInput(before, 'Acme', 'token=example'), undefined)
  assert.deepEqual(workflowInputs(draft.steps), ['Client', 'week'])
  assert.equal(workflowProblem(draft), '')
  assert.deepEqual(fillWorkflow(draft.steps, ['  $& $1  ', 'May']), [
    { kind: 'analysis', instruction: 'Identify the decisions for $& $1 in May.' },
    { kind: 'email', instruction: 'Draft an email about $& $1 using those decisions.' },
  ])
  for (const values of [[], ['one'], ['one', 'two', 'three'], ['', 'May'], ['{{week}}', 'May'], ['a\nstep', 'b']])
    assert.ok(workflowRunProblem(draft, values))
  const steps = [{ kind: 'analysis' as const, instruction: '{{first}} {{first}} {{first}}' }]
  assert.ok(workflowRunProblem({ name: 'Summary', steps }, ['az '.repeat(65)]))
  assert.ok(
    workflowRunProblem(
      { name: 'Summary', steps: [...steps, { kind: 'analysis', instruction: 'This This This' }] },
      ['This'],
    ),
  )
  for (const instruction of [
    '{{}}',
    '{{a.b}}',
    '{{a',
    '{{1}}',
    '{{{nested}}}',
    '{{' + 'a'.repeat(33) + '}}',
    Array.from({ length: 9 }, (_, i) => '{{a' + i + '}}').join(' '),
  ])
    assert.ok(workflowProblem({ ...draft, steps: [{ kind: 'document', instruction }] }), instruction)
})

test('template storage is bounded, strict and channel scoped, with deletion on reset or channel removal', (t) => {
  const s = workspace(t)
  createWorkflowStorage(s)
  const home = addChannel(s)
  const group = addChannel(s, 'group')
  const session = addChannel(s, 'session')
  const one = save(s)
  const two = saveWorkflow(s, { channel: home.id, ...draft })
  assert.deepEqual(listWorkflows(s, channel), [one])
  assert.deepEqual(listWorkflows(s, home.id), [two])
  assert.throws(
    () => saveWorkflow(s, { channel, ...draft, name: '  ＷEEKLY   UPDATE ' }),
    /different workflow name/,
  )
  assert.throws(() => deleteWorkflow(s, two.id, { channel, revision: 1 }), /no longer available/)
  assert.throws(() => prepareWorkflow(s, two.id, run()), /no longer available/)
  assert.throws(() => saveWorkflow(s, { channel, ...draft, revision: 1 }, two.id), /no longer available/)
  for (const id of [session.id, group.id, 'missing']) {
    assert.throws(() => saveWorkflow(s, { channel: id, ...draft }), /active chat/)
    assert.throws(() => listWorkflows(s, id), /active chat/)
  }
  s.patch('channels', home.id, { parent: group.id })
  s.patch('channels', group.id, { archived: true })
  assert.throws(() => listWorkflows(s, home.id), /active chat/)
  assert.throws(() => prepareWorkflow(s, two.id, { ...run(), channel: home.id }), /active chat/)
  s.patch('channels', group.id, { archived: false })
  s.patch('channels', home.id, { archived: true })
  assert.throws(() => listWorkflows(s, home.id), /active chat/)
  s.remove('channels', home.id)
  assert.deepEqual(
    s.db
      .prepare('SELECT id FROM workflows')
      .all()
      .map((r) => r.id),
    [one.id],
  )
  const edited = saveWorkflow(s, { channel, ...draft, name: 'Client roundup', revision: 1 }, one.id)
  assert.equal(edited.revision, 2)
  assert.equal(edited.id, one.id)
  assert.throws(() => saveWorkflow(s, { channel, ...draft, revision: 1 }, one.id), /changed/)
  assert.throws(() => deleteWorkflow(s, one.id, { channel, revision: 1 }), /changed/)
  assert.throws(() => prepareWorkflow(s, one.id, run()), /changed/)
  assert.equal(listWorkflows(s, channel)[0].name, edited.name)
  deleteWorkflow(s, one.id, { channel, revision: 2 })
  assert.deepEqual(listWorkflows(s, channel), [])
  const third = save(s)
  prepareWorkflow(s, third.id, run())
  s.reset()
  assert.deepEqual(listWorkflows(s, channel), [])
  assert.equal(s.db.prepare('SELECT count(*) n FROM workflow_runs').get()?.n, 0)
})

test('workflows survive a restart independently of examples and never copy job or approval payloads', (t) => {
  const dir = folder(t)
  const first = new Store(dir)
  createWorkflowStorage(first)
  const one = save(first)
  first.close()
  const s = new Store(dir)
  t.after(() => s.close())
  createWorkflowStorage(s)
  assert.deepEqual(listWorkflows(s, channel), [one])
  const baseline = s.revision
  for (const field of [
    { source: 'secret' },
    { connections: [] },
    { model: {} },
    { notes: [] },
    { research: 'stale' },
    { goal: {} },
    { artifacts: ['ref'] },
    { approved: true },
  ])
    assert.throws(() => saveWorkflow(s, { channel, ...draft, ...field }))
  for (const type of ['web', 'sources', 'check', 'send_email', 'tool', 'browser', 'shell', 'delete'])
    assert.throws(() =>
      saveWorkflow(s, { channel, name: 'Bad output', steps: [{ kind: type, instruction: 'Do this' }] }),
    )
  for (const steps of [
    [],
    [...draft.steps, draft.steps[1]],
    [{ ...draft.steps[0], result: 'unseen' }],
    Array(8).fill(draft.steps[0]),
  ])
    assert.throws(() => saveWorkflow(s, { channel, name: 'Bad steps', steps }))
  for (const field of [
    { confirmOnline: true },
    { approvals: [] },
    { model: {} },
    { steps: [] },
    { attachments: ['id'] },
    { task: 'task' },
    { channel: 'elsewhere' },
  ])
    assert.throws(() => prepareWorkflow(s, one.id, { ...run(), ...field }))
  assert.equal(s.revision, baseline)
  assert.deepEqual(s.all('jobs'), [])
  assert.deepEqual(s.all('approvals'), [])
})

test('private text is refused before storage, on substitution and before creating a goal', (t) => {
  const s = workspace(t)
  createWorkflowStorage(s)
  const one = save(s)
  const before = s.revision
  for (const secret of [
    'password: fixture',
    'token=fixture',
    'my PIN is 123456',
    'AUTH_TOKEN=fixture',
    'access code is 123456',
    'Authorization: Bearer fake',
    'API_KEY=demo',
    '-----BEGIN PRIVATE KEY-----',
    'sk-fixture-1234512345',
    'github_pat_fakefakefake',
    'https://example.org',
    'hi@fixture.test',
    '4111 1111 1111 1111',
    '/Users/demo/file',
    'test\u202Ewrong',
    'bad\u0000data',
  ]) {
    assert.ok(privateWorkflowText(secret), secret)
    assert.throws(() => saveWorkflow(s, { channel, ...draft, name: secret }))
    assert.throws(() =>
      saveWorkflow(s, { channel, name: 'Example', steps: [{ kind: 'document', instruction: secret }] }),
    )
    assert.throws(() => prepareWorkflow(s, one.id, { ...run(), values: [secret, 'March'] }))
    assert.throws(() => prepareWorkflow(s, one.id, { ...run(), context: secret }))
  }
  assert.ok(
    workflowRunProblem({ name: 'Test', steps: [{ kind: 'document', instruction: 'Review pass{{part}}.' }] }, [
      'word',
    ]),
  )
  assert.equal(before, s.revision)
  assert.equal(s.all('jobs').length, 0)
})

test('chat commands only offer an exact local choice in the current ordinary chat', (t) => {
  const s = workspace(t)
  createWorkflowStorage(s)
  const workflow = save(s)
  const other = addChannel(s)
  const code = addChannel(s, 'session')
  const same = (text: string, more: Partial<Compose> = {}) => workflowShortcut(s, { channel, text, ...more })
  assert.equal(same('/teach')?.link.teach, true)
  assert.equal(same('Save this as a workflow.')?.link.teach, true)
  assert.equal(same('Please show my workflows')?.link.type, 'workflows')
  const revision = s.revision
  for (const command of [
    '/workflow Weekly update',
    'Run my WEEKLY UPDATE workflow.',
    'Please run workflow “Weekly update”',
  ])
    assert.equal(same(command)?.link.id, workflow.id)
  assert.throws(() => same('/workflow token=fixture'), /private details/)
  assert.throws(() => same('/workflow ' + 'a'.repeat(5000)), /workflow name/)
  assert.equal(same('Run workflow Weekly')?.link.id, undefined)
  assert.equal(same('Run workflow Weekly update', { channel: other.id })?.link.id, undefined)
  for (const command of [
    'How do I run a workflow?',
    'Do not run the weekly update workflow',
    'Explain workflows',
    'Weekly update',
    'Example\n/workflow Weekly update',
  ])
    assert.equal(same(command), undefined)
  for (const extra of [
    { channel: code.id },
    { browser: true },
    { past: 'past' },
    { goalModel: s.settings.model },
    { attachments: ['file'] },
    { task: 'task' },
    { quote: 'message' },
    { intent: 'task' as const },
  ])
    assert.equal(same('/workflow Weekly update', extra), undefined)
  assert.equal(s.revision, revision)
  assert.deepEqual(s.liveJobs(), [])
})

test('replay atomically creates only one reviewable plan and starts solely via normal goal controls', async (t) => {
  const s = workspace(t)
  createWorkflowStorage(s)
  const workflow = save(s)
  s.addMessage({ channel, role: 'user', text: 'Never include unrelated history' })
  const op = { ...run(), context: 'The new layout is approved.' }
  const before = s.revision
  const goal = prepareWorkflow(s, workflow.id, op)
  assert.equal(s.revision, before + 1)
  assert.equal(prepareWorkflow(s, workflow.id, op).id, goal.id)
  assert.throws(() => prepareWorkflow(s, workflow.id, { ...op, context: 'Another request' }), /current inputs/)
  assert.equal(s.revision, before + 1)
  const { card, task, j } = loadGoal(s, goal.id)
  assert.equal(card.phase, 'ready')
  assert.equal(card.modelCalls, 0)
  assert.equal(task.status, 'input')
  assert.equal(j.state, 'finished')
  assert.equal(s.need('messages', j.input!).command, true)
  assert.equal(card.connections, undefined)
  assert.equal(card.notes, undefined)
  assert.equal(j.research, undefined)
  assert.equal(j.allowChatTools, undefined)
  assert.deepEqual(s.liveJobs(), [])
  assert.deepEqual(s.all('approvals'), [])
  assert.deepEqual(
    card.steps.map((step) => step.kind),
    ['analysis', 'email', 'check'],
  )
  assert.deepEqual(
    card.steps.slice(0, 2).map(({ kind, instruction }) => ({ kind, instruction })),
    fillWorkflow(workflow.steps, op.values),
  )
  assert.deepEqual(listWorkflows(s, channel), [workflow])
  const calls: string[] = []
  const stream: Stream = async function* (request) {
    calls.push(JSON.stringify(request.messages))
    if (Object.hasOwn(request.jsonSchema?.properties || {}, 'subject'))
      yield JSON.stringify({ subject: 'Garden update', body: 'The new layout is approved.' })
    else yield 'The new layout is approved.'
  }
  // The fixture has no connectors, tools, browser or network.
  const worker = { store: s, stream, kit: { list: () => [] } } as unknown as Worker
  const steps = fillWorkflow(draft.steps, op.values)
  const start = { action: 'start', revision: card.revision, steps, model: s.settings.model }
  const dispatch = (fields: object) => runCommand(worker, goal.id, { ...start, ...fields }, () => undefined)
  assert.throws(() => dispatch({ model: { provider: 'codex', model: '' } }), /Confirm/)
  assert.throws(() => dispatch({ steps: [{ kind: 'sources', instruction: 'search' }, ...steps] }), /connections/)
  assert.throws(() => dispatch({ steps: [{ kind: 'web', instruction: 'read' }, ...steps] }), /web pages/)
  assert.deepEqual(calls, [])
  dispatch({})
  assert.throws(() => dispatch({}), /changed/)
  for (let i = 0; i < 3; i++) {
    const [queued] = s.liveJobs()
    assert.equal(queued.mode, 'goal')
    const running = s.patch('jobs', queued.id, { state: 'running' })
    await runGoal(worker, running, new AbortController().signal)
  }
  assert.equal(loadGoal(s, goal.id).card.phase, 'complete')
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.match(call, /North garden/)
    assert.match(call, /The new layout is approved/)
    assert.doesNotMatch(call, /unrelated history|\{\{client/i)
  }
  const [approval] = s.all('approvals')
  assert.equal(approval.state, 'pending')
  assert.equal(approval.action.type, 'draft_email')
  assert.deepEqual(approval.action.to, [])
  const second = prepareWorkflow(s, workflow.id, { ...run(), values: ['South garden', 'April'] })
  assert.notEqual(second.id, goal.id)
  assert.equal(second.goal?.phase, 'ready')
  assert.doesNotMatch(JSON.stringify(second), /North garden|new layout|Garden update/)
  assert.deepEqual(s.liveJobs(), [])
  deleteWorkflow(s, workflow.id, { channel, revision: 1 })
  assert.equal(s.db.prepare('SELECT count(*) n FROM workflow_runs').get()?.n, 0)
  assert.equal(s.need('approvals', approval.id).state, 'pending')
  assert.equal(loadGoal(s, goal.id).card.phase, 'complete')
})

test('desktop routes require this workspace and a same-origin JSON review, including edits and replay', async (t) => {
  const s = workspace(t)
  const api = express()
  registerWorkflows(api, s)
  const host = '127.0.0.1:9090'
  const request = (method: string, url: string, body?: unknown, extra: Record<string, string> = {}) =>
    new Promise<{ status: number; data?: string }>((resolve, reject) => {
      const socket = new Socket()
      const req: IncomingMessage = Object.assign(new IncomingMessage(socket), {
        method,
        url,
        body,
        headers: {
          host,
          origin: 'http://' + host,
          'content-type': 'application/json',
          'content-length': String(JSON.stringify(body)?.length || 0),
          'x-opendawn': '1',
          'x-opendawn-workspace': s.workspaceId,
          ...extra,
        },
      })
      const res: ServerResponse = Object.assign(new ServerResponse(req), {
        end(data?: Buffer) {
          socket.destroy()
          resolve({ status: res.statusCode, data: data?.toString() })
        },
      })
      // Invoke the actual Express handlers with an unconnected fixture socket.
      api(req as Request, res as Response, (error: unknown) => {
        socket.destroy()
        reject(error || new Error('No matching route'))
      })
    })
  const denied = (err: unknown) => err instanceof AppError && err.status === 403
  await assert.rejects(request('GET', '/workflows?channel=' + channel, undefined, { 'x-opendawn': '' }), denied)
  await assert.rejects(
    request('GET', '/workflows?channel=' + channel, undefined, { 'x-opendawn-workspace': 'other' }),
    denied,
  )
  await assert.rejects(
    request('POST', '/workflows', { channel, ...draft }, { origin: 'http://elsewhere.test' }),
    denied,
  )
  await assert.rejects(
    request('POST', '/workflows', { channel, ...draft }, { 'content-type': 'text/plain' }),
    denied,
  )
  assert.deepEqual(listWorkflows(s, channel), [])
  const created = await request('POST', '/workflows', { channel, ...draft })
  const [one] = listWorkflows(s, channel)
  assert.deepEqual(JSON.parse(created.data!), one)
  const path = '/workflows/' + one.id
  const updated = await request('PUT', path, { channel, ...draft, name: 'Roundup', revision: 1 })
  assert.equal(JSON.parse(updated.data!).revision, 2)
  assert.equal(JSON.parse((await request('GET', '/workflows?channel=' + channel)).data!)[0].name, 'Roundup')
  await assert.rejects(request('POST', path + '/run', { ...run(), revision: 2 }, { origin: '' }), denied)
  assert.equal(s.all('jobs').length, 0)
  const ready = await request('POST', path + '/run', { ...run(), revision: 2 })
  assert.equal(JSON.parse(ready.data!).goal.phase, 'ready')
  assert.equal((await request('DELETE', path, { channel, revision: 2 })).status, 204)
  assert.deepEqual(listWorkflows(s, channel), [])
})
