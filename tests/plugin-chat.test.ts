import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mainId as channel } from '../shared/app.ts'
import type { Connector, McpTool } from '../shared/connectors.ts'
import { actionType, enqueue } from '../server/intent.ts'
import { actionPrompt, planAction } from '../server/reviews.ts'
import { pluginScope, relevantTools } from '../server/plugin-targets.ts'
import { appFixture, idle, job } from './harness.ts'
import { syntheticMcp } from './mcp-oauth-fixture.ts'
import { workOAuthFixture } from './work-oauth-fixture.ts'

async function chat(t: TestContext) {
  const {
    worker: w,
    store: s,
    calls,
  } = await appFixture(t, async function* (req) {
    const tool = req.tools?.find((v) => v.definition.name.endsWith('_find_issue'))
    const slack = req.tools?.find((v) => v.definition.name.endsWith('_draft_slack_message'))
    if (tool) tool.call = {}
    else if (slack) slack.call = { body: 'Model draft.' }
    else yield 'No tool selected.'
  })
  const kit = w.kit
  const send = async (text: string, desktopChat = true) => {
    const m = enqueue(s, { channel, text }, { desktopChat, chatConnections: () => kit.list() })
    w.kick()
    await idle(s)
    const reply = s.need('messages', m.id)
    assert.equal(reply.status, 'done', reply.error)
    return reply
  }
  return { w, s, kit, calls, send }
}

async function linear(t: TestContext) {
  const app = await chat(t)
  const { kit } = app
  const p = syntheticMcp()
  t.after(p.restore)
  async function connect(name: string) {
    const signal = AbortSignal.timeout(5000)
    const start = kit.offerMcp({ source: 'catalog', provider: 'linear', name })
    kit.activateMcp(start.handle)
    const url = await kit.launchMcp(start.launch.split('/').at(-1)!, 4417, signal)
    const reply = p.authorize(new URL(url))
    await kit.finishMcp(reply.searchParams.get('state')!, 'fake-code', p.origin, false, signal)
    const result = await kit.pollMcp(start.handle, signal)
    assert.equal(result.status, 'connected')
    return result.id
  }
  const id = await connect('Linear')
  return { ...app, p, id, connect }
}

test('chat opens the OAuth directory or a specific hosted setup without authorizing anything', async (t) => {
  const { send, s, kit } = await chat(t)
  const p = syntheticMcp()
  t.after(p.restore)
  const directory = await send('I don’t see the OAuth connection list in my app')
  assert.deepEqual(directory.link, { type: 'plugins', id: 'oauth', title: 'OAuth connections' })
  const initial = s.all('tasks')
  const missing = await send('Add a task in Todoist to buy milk')
  assert.deepEqual(missing.link, { type: 'plugins', id: 'oauth-todoist', title: 'Todoist' })
  assert.deepEqual(s.all('tasks'), initial)
  assert.equal(s.all('approvals').length, 0)
  for (const [text, id] of [
    ['Connect my Linear account', 'oauth-linear'],
    ['Set up Notion MCP', 'oauth-notion'],
    ['Connect Notion', 'notion'],
  ]) {
    const result = await send(text)
    assert.equal(result.link?.type, 'plugins')
    assert.equal(result.link.id, id)
    assert.match(result.text, /isn’t connected/)
  }
  assert.ok(!kit.list().some((c) => c.kind === 'mcp'))
  assert.deepEqual(p.log, [])
  assert.equal(s.all('approvals').length, 0)
})

test('ordinary words, quoted examples and competing service names cannot silently redirect chat', async (t) => {
  const { send, s, kit, p, calls } = await linear(t)
  const server = kit.list().find((c) => c.kind === 'mcp')!
  const list = [
    server,
    ...['Square', 'Resend', 'Work'].map((name) => ({ ...server, name, id: name, oauth: undefined })),
  ]
  for (const text of [
    'What is the area in square feet?',
    'What is a linear equation?',
    'Check my linear regression.',
    'Please resend the report',
    'Please resend my email',
    'What is the formula for my linear regression project?',
    'Create a task for work',
    "Write a story about 'Linear'",
    'He said ‘search Linear’',
  ]) {
    assert.equal(pluginScope(text, []), undefined, text)
    assert.equal(pluginScope(text, list), undefined, text)
  }
  for (const text of [
    'Check if any Linear tickets are blocked',
    'Show my open linear bugs',
    'Find issues in linear',
  ])
    assert.equal(pluginScope(text, list)?.ids.length, 1, text)
  for (const text of ['Add a task in Todoist to finish work', 'Create a Todoist task to buy granola'])
    assert.equal(pluginScope(text, list)?.missing, 'todoist', text)
  for (const text of ['Move the Linear issue to Todoist', 'Add a task in Todoist and Linear']) {
    const reply = await send(text)
    assert.match(reply.text, /multiple services/)
    assert.equal(reply.link?.type, 'plugins')
    assert.equal(reply.link.id, 'oauth')
  }
  assert.equal(s.all('approvals').length, 0)
  assert.equal(calls.length, 0)
  assert.ok(!p.log.includes('tools/call'))
})

test('only the current typed request and relevant schemas reach the model, a signed review runs nothing', async (t) => {
  const { p, id, calls, s, send } = await linear(t)
  s.addMessage({ channel, role: 'assistant', text: '- Private earlier list\n- Another private task' })
  const initial = await send('Check my emails every 15 minutes')
  const before = s.need('routines', initial.routine!)
  const log = p.log.slice()
  const query = 'Which issues in Linear are still open?'
  const response = await send(query)
  assert.equal(response.task, undefined)
  const card = s.need('approvals', response.approval!)
  assert.equal(card.state, 'pending')
  assert.deepEqual(card.action, { type: 'call_tool', connectorId: id, tool: 'find_issue', args: {} })
  assert.ok(s.proposal(card.id).signature)
  assert.deepEqual(calls.at(-1)?.messages, [{ role: 'user', content: query }])
  assert.doesNotMatch(
    JSON.stringify(calls),
    /Private earlier|private task|update_schedule|save_tasks|fixture-private|local-client/,
  )
  assert.ok(!JSON.stringify(calls).includes(id))
  const result = await send('Test my Linear connection')
  assert.match(result.text, /saved tool definitions/)
  assert.equal(calls.at(-1)?.tools?.[0].definition.name, 'inspect_connection')
  assert.equal(s.all('approvals').length, 1)
  assert.deepEqual(s.need('routines', initial.routine!), before)
  assert.deepEqual(p.log, log)
})

test('shared tool names cannot silently select the first connection, in natural chat or explicit MCP reviews', async (t) => {
  const { connect, send, s, kit, p, calls } = await linear(t)
  const second = await connect('Side project')
  const ambiguous = await send('Find open issues in Linear')
  assert.match(ambiguous.text, /More than one connection/)
  assert.equal(calls.length, 0)
  assert.equal(s.all('approvals').length, 0)
  const exact = await send('Find open issues in Side project')
  assert.equal(s.proposal(exact.approval!).action.connectorId, second)
  const raw = JSON.stringify({ tool: 'find_issue', args: {} })
  const explicit = job(s, 'Use the MCP tool find_issue on Side project', 'action')
  const prompt = actionPrompt(explicit, kit.list())
  assert.ok(prompt.includes('find_issue') && !prompt.includes('get_team'))
  const action = planAction(explicit, raw, kit.list(), [], 'UTC')
  assert.equal(action.type, 'call_tool')
  assert.equal(action.connectorId, second)
  const unnamed = job(s, 'Call the MCP tool find_issue', 'action')
  assert.throws(() => planAction(unnamed, raw, kit.list(), [], 'UTC'), /More than one server/)
  assert.throws(
    () => planAction(explicit, JSON.stringify({ tool: 'get_team', args: {} }), kit.list(), [], 'UTC'),
    /matching/,
  )
  assert.ok(!p.log.includes('tools/call'))
})

test('malformed calls, changed accounts, negation and non-desktop requests cannot create an MCP review', async (t) => {
  const { send, s, kit, w, id, calls, p } = await linear(t)
  await send('Find my open issues in Linear', false)
  await send('Do not use Linear. What is an issue?')
  for (const text of [
    'Do not run the MCP tool on Linear',
    'Explain how to use this MCP tool',
    'He said “call the Linear MCP tool”',
  ]) {
    assert.equal(actionType({ channel, text }), undefined)
    assert.equal(pluginScope(text, kit.list()), undefined)
  }
  assert.ok(!calls.some((c) => c.tools?.some((t) => t.definition.name.startsWith('review_'))))
  w.stream = async function* (req) {
    for (const tool of req.tools || []) tool.call = {}
  }
  assert.match((await send('Find my issues in Linear')).text, /Nothing has run/)
  w.stream = async function* (req) {
    req.tools![0].call = 'not an object'
  }
  assert.match((await send('Find my issues in Linear')).text, /Nothing has run/)
  w.stream = async function* (req) {
    req.tools![0].call = {}
    kit.disconnect(id)
  }
  assert.match((await send('Find my issues in Linear')).text, /connection changed/)
  assert.equal(s.all('approvals').length, 0)
  assert.ok(!p.log.includes('tools/call'))
})

test('selected CLI models can return a scoped review but cannot dispatch a native tool', async (t) => {
  const { s, w, send, p, id } = await linear(t)
  s.meta('preferences', { ...s.settings, model: { provider: 'codex', model: 'fixture' } })
  w.stream = async function* (req) {
    assert.equal(req.responseFormat, 'json')
    assert.equal(req.tools, undefined)
    assert.ok(!req.system.includes(id))
    const tool = req.system.match(/review_\d+_find_issue/)![0]
    yield JSON.stringify({ tool, args: {} })
  }
  const result = await send('What issues do I have in Linear?')
  assert.equal(s.proposal(result.approval!).action.connectorId, id)
  assert.ok(!p.log.includes('tools/call'))
})

test('Slack chat binds #channel and the exact quoted message to one signed review, no posts or email drafts', async (t) => {
  const { send, s, kit, calls } = await chat(t)
  const provider = workOAuthFixture(t, 'slack')
  const read = await provider.connect(kit)
  const request = 'Send a Slack message to #project saying “Release pushed to Friday.”'
  assert.match((await send(request)).text, /Send as me/)
  kit.disconnect(read.id)
  provider.send = true
  const c = await provider.connect(kit)
  assert.match((await send('Post “hello” to #elsewhere on Slack')).text, /Name one connected/)
  assert.match((await send('Post to #project and #sales on Slack')).text, /Name one connected/)
  assert.match((await send('Send a Slack DM to Robin')).text, /Name one connected/)
  assert.match((await send('Send a Slack DM to Robin about #project')).text, /Name one connected/)
  assert.equal(s.all('approvals').length, 0)
  const result = await send(request)
  const card = s.need('approvals', result.approval!)
  assert.equal(card.state, 'pending')
  assert.deepEqual(s.proposal(card.id).action, {
    type: 'send_slack_message',
    connectorId: c.id,
    body: 'Release pushed to Friday.',
  })
  assert.deepEqual(
    calls.at(-1)?.tools?.map((t) => t.definition.name),
    ['review_0_draft_slack_message'],
  )
  assert.equal(s.all('approvals').length, 1)
  assert.match((await send('Post to Slack #project saying “@channel hurry!”')).text, /broadcast mentions/)
  assert.equal(s.all('approvals').length, 1)
  assert.deepEqual(provider.messages, [])
})

test('quoted names never choose a target and late-page tools stay selectable without truncating schemas', () => {
  const inputSchema = { type: 'object', properties: {} }
  const many = Array.from({ length: 190 }, (_, i): McpTool => ({
    name: 'option_' + i,
    description: 'Repeated data. '.repeat(100),
    inputSchema,
  }))
  const important = { name: 'find_invoice', description: 'Find an invoice', inputSchema }
  const tools = [...many, important]
  const list: Connector[] = [
    { id: 'a', name: 'Billing', kind: 'mcp', tools, createdAt: '', sources: ['tool'], actions: ['call_tool'] },
  ]
  assert.equal(pluginScope('Write a story about “Billing”', list), undefined)
  assert.deepEqual(relevantTools('Use tool find_invoice', tools), [important])
  const sorted = relevantTools('Find invoices from Billing', tools)
  assert.equal(sorted[0].name, 'find_invoice')
  assert.ok(sorted.length <= 10 && JSON.stringify(sorted).length < 12500)
})
