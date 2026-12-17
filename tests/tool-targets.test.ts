import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Connector, SourceKind } from '../shared/connectors.ts'
import { pluginScope } from '../server/plugin-targets.ts'
import { offers } from '../server/tools/model.ts'
import { addChannel, job, workspace } from './harness.ts'

function service(kind: Connector['kind'], name: string, source: SourceKind, id = kind + '-one'): Connector {
  return { id, kind, name, sources: [source], actions: [], createdAt: '2026-03-12' }
}
function server(name: string, id: string, origin?: string): Connector {
  return {
    ...service('mcp', name, 'tool', id),
    oauth: !!origin,
    origin,
    actions: ['call_tool'],
    tools: ['find_issue', 'get_team', 'list_tasks', 'send_message', 'get_and_delete'].map((name) => ({
      name,
      description: 'Saved definition',
      inputSchema: { type: 'object', properties: {} },
    })),
  }
}

const slack = { ...service('slack', 'Slack · sample / #release', 'chat'), work: { target: 'C01', briefs: false } }
const github = {
  ...service('github', 'GitHub · acme/project', 'issue'),
  work: { target: 'acme/project', briefs: false },
}
const linear = server('Linear', 'linear-account', 'https://mcp.linear.app')
const todoist = server('Todoist', 'todo-account', 'https://ai.todoist.net')
const personal = server('Side project', 'linear-personal', 'https://mcp.linear.app')
const notion = service('notion', 'Notion · Roadmap', 'page')
const hostedNotion = server('Notion', 'notion-hosted', 'https://mcp.notion.com')
const google: Connector = {
  ...service('google', 'primary@example.test', 'mail'),
  sources: ['event', 'mail', 'file'],
  google: { services: ['calendar', 'gmail', 'drive'] },
}
const list = [slack, github, linear, todoist, notion, hostedNotion, google]
function scope(text: string, accounts = list) {
  const result = pluginScope(text, accounts)
  assert.equal(result?.kind, 'tools', text)
  return result
}

test('user-named sources, coordinated searches and sequential detail requests create finite account sets', () => {
  for (const text of [
    'Compare Linear issues to Slack updates and tell me what changed.',
    'What changed in Slack and Linear?',
    'What did I miss across Slack and Linear?',
    'What’s new in Linear and Slack?',
    'Check Linear for launch tickets and compare them to Slack messages.',
    'Compare the latest Slack update with my open Linear issues.',
    'Search Slack for launch mentions and check Linear issues.',
    'Cross-check Slack messages against Linear tickets.',
  ]) {
    const target = scope(text)
    assert.deepEqual(target.ids.sort(), [slack.id, linear.id].sort(), text)
  }
  const single = scope('Find GitHub issues for the launch then read their details.')
  assert.deepEqual(single.ids, [github.id])
  assert.equal(pluginScope('Search GitHub for launch issues', list), undefined)
  assert.equal(pluginScope('Summarize the latest messages on Slack', list), undefined)
  assert.equal(pluginScope('Show me open tickets in Linear', list)?.kind, 'mcp')
  assert.equal(pluginScope('Post to Slack #release saying “Hello”', list)?.kind, 'slack')
  assert.deepEqual(pluginScope('Move the Linear issue to Todoist', list), { kind: 'mcp', ids: [] })
  const pair = scope('Combine Linear issues with my Todoist tasks and list outstanding items.')
  assert.deepEqual(pair.ids.sort(), [linear.id, todoist.id].sort())
  const available = offers(pair, { steps: [], receipts: [] }, list, 'Compare Linear issues with Todoist tasks', [])
  assert.ok(available.some((o) => o.kind === 'review' && o.target.id === linear.id))
  assert.ok(available.some((o) => o.kind === 'review' && o.target.id === todoist.id))
  assert.equal(new Set(available.map((o) => o.definition.name)).size, available.length)
  assert.doesNotMatch(
    JSON.stringify(available.map((o) => o.definition)),
    /send_message|get_and_delete|linear-account|todo-account/,
  )
})

test('examples, topic terms, negated destinations, schedules, product advice and handoffs give no extra authority', (t) => {
  for (const text of [
    'Don’t compare my GitHub issues with Slack updates.',
    'Do not use Linear or Slack to look up tickets.',
    'Search Slack for Linear issues',
    'Find Slack updates about GitHub pull requests',
    'Search Slack for “GitHub and Linear issues”',
    'Show me how to compare my GitHub issues with Slack messages',
    'Explain how to compare Slack messages with Linear tickets.',
    'Write a fictional comparison of my Slack messages and GitHub issues.',
    'Compare GitHub and Slack pricing for startups',
    'Compare Slack and GitHub features',
    'What is a linear regression using data in square feet?',
    'Compare GitHub issues with Slack messages without using Slack',
    'Compare Linear tickets with Slack updates, not Todoist',
    'Compare Slack and GitHub messages every hour',
    'He wrote “Compare Linear issues to Slack updates”',
    'Read https://example.invalid/Slack and compare it with “Linear tickets”',
    'Tell the coding session Project to compare GitHub issues with Slack updates',
  ])
    assert.equal(pluginScope(text, list), undefined, text)
  const s = workspace(t)
  addChannel(s, 'session', 'Garden')
  const handoff = job(s, 'Send a message to Garden: compare Linear issues and Slack updates.')
  assert.equal(pluginScope(handoff.compose.text, list, { store: s, input: handoff.input! }), undefined)
  const q = scope('Compare Slack updates with GitHub issues about Linear tickets.')
  assert.deepEqual(q.ids.sort(), [slack.id, github.id].sort())
  const reports = server('Reports', 'reports')
  assert.deepEqual(pluginScope('Search Reports for Linear issues', [...list, reports]), {
    kind: 'mcp',
    ids: [reports.id],
  })
})

test('ambiguity, missing access, explicit channel or repository mismatch and disabled capabilities fail closed', () => {
  const slackTwo = {
    ...slack,
    id: 'another-slack',
    name: 'Slack · sample / #other',
    work: { target: 'C02', briefs: false },
  }
  const message = 'Compare GitHub issues with Slack updates'
  const many = [...list, slackTwo]
  assert.match(scope(message, many).problem!.text, /More than one connection/)
  assert.deepEqual(scope(message + ' in #other', many).ids.sort(), [slackTwo.id, github.id].sort())
  for (const name of ['#unknown', '#other and #release', 'another/repository']) {
    const unavailable = scope(message + ' in ' + name)
    assert.ok(unavailable.problem)
    assert.deepEqual(unavailable.ids, [])
  }
  const more = [...list, personal]
  assert.match(scope('Compare Linear issues to Slack updates', more).problem!.text, /More than one connection/)
  assert.deepEqual(
    scope('Compare issues in Side project with Slack updates', more).ids.sort(),
    [personal.id, slack.id].sort(),
  )
  const missing = scope('Compare Linear issues to Slack updates', [slack])
  assert.equal(missing.problem?.link?.type, 'plugins')
  assert.equal(missing.problem.link.id, 'oauth-linear')
  assert.deepEqual(missing.ids, [])
  assert.ok(scope('Compare Linear issues to Slack updates', [slack, { ...linear, actions: [] }]).problem)
  assert.ok(scope('Compare Linear issues to Slack updates', [linear, { ...slack, sources: [] }]).problem)
  assert.ok(scope('Search GitHub, Gmail, Google Calendar, Slack and Notion for the latest changes').problem)
})

test('native Notion is preferred, explicit MCP and selected Google services stay distinct', () => {
  assert.deepEqual(scope('Compare Notion pages with Slack messages').ids.sort(), [notion.id, slack.id].sort())
  assert.deepEqual(
    scope('Compare Notion MCP pages with Slack messages').ids.sort(),
    [hostedNotion.id, slack.id].sort(),
  )
  const q = scope('Compare Gmail messages with Google Calendar events')
  assert.deepEqual(
    q.targets.map((t) => [t.id, t.source]),
    [
      [google.id, 'mail'],
      [google.id, 'event'],
    ],
  )
  assert.ok(
    scope('Compare Gmail messages with Slack updates', [slack, { ...google, google: { services: ['drive'] } }])
      .problem,
  )
  const account2 = { ...google, id: 'second', name: 'second@example.test' }
  assert.ok(scope('Compare Gmail messages with Slack updates', [slack, google, account2]).problem)
  assert.deepEqual(
    scope('Compare Gmail second@example.test messages with Slack updates', [slack, google, account2]).ids.sort(),
    [slack.id, account2.id].sort(),
  )
})

test('accounts with missing permission cannot redirect a request to another account', () => {
  const second = { ...google, id: 'second', name: 'second@example.test' }
  const readonly: Connector = { ...google, sources: ['file'], google: { services: ['drive'] } }
  for (const name of ['primary@example.test', 'removed@example.test']) {
    const q = scope('Compare Gmail ' + name + ' messages with Slack updates', [slack, readonly, second])
    assert.deepEqual(q.ids, [])
    assert.ok(q.problem)
  }
  const overlap = { ...slack, name: 'Slack · sample / #linear' }
  const q = scope('Compare GitHub issues with Slack #linear updates', [overlap, github, linear])
  assert.deepEqual(q.ids.sort(), [github.id, slack.id].sort())
  const repeated = scope('Compare messages in Reports with Slack updates', [
    slack,
    server('Reports', 'one'),
    server('Reports', 'two'),
  ])
  assert.match(repeated.problem!.text, /More than one connection/)
})

test('the comparison budget ranks eligible MCP lookups before counting definitions', () => {
  const tools = [
    ...Array.from({ length: 14 }, (_, i) => ({
      name: 'update_issue_' + i,
      description: 'Compare Slack issues',
      inputSchema: { type: 'object' },
    })),
    { name: 'list_issues', description: 'Read tickets', inputSchema: { type: 'object' } },
  ]
  const accounts = [slack, { ...linear, tools }]
  const text = 'Compare Linear issues with Slack updates'
  const selected = scope(text, accounts)
  function reviews(request: string) {
    return offers(selected, { steps: [], receipts: [] }, accounts, request, [])
      .filter((o) => o.kind === 'review')
      .map((o) => o.definition.name)
  }
  assert.deepEqual(reviews(text), ['review_0_list_issues'])
  assert.deepEqual(reviews(text + ' using update_issue_1'), [])
})

test('Apple sources require a live grant and service selection on a specific connection', () => {
  const calendar: Connector = {
    ...service('apple', 'Apple Calendar', 'event', 'events'),
    apple: 'calendar',
    appleStatus: 'connected',
  }
  const reminders: Connector = {
    ...service('apple', 'Apple Reminders', 'reminder', 'reminders'),
    apple: 'reminders',
    appleStatus: 'connected',
  }
  const text = 'Compare Apple Calendar events to Apple Reminders today'
  assert.deepEqual(scope(text, [calendar, reminders]).ids, ['events', 'reminders'])
  for (const state of ['denied', 'offline', undefined] as const) {
    assert.deepEqual(scope(text, [calendar, { ...reminders, appleStatus: state }]).ids, [])
  }
})

test('each named mail or calendar service keeps the account written beside it', () => {
  const other = { ...google, id: 'other', name: 'other@example.test' }
  const outlook: Connector = {
    ...service('microsoft', 'Outlook · other@example.test', 'mail'),
    work: { target: 'other@example.test', briefs: false },
  }
  const list = [google, other, slack, outlook]
  const both = scope(
    'Compare Gmail primary@example.test messages with Google Calendar other@example.test events',
    list,
  )
  assert.deepEqual(
    both.targets.map((t) => [t.id, t.source]),
    [
      [google.id, 'mail'],
      [other.id, 'event'],
    ],
  )
  const same = scope('Compare Gmail primary@example.test messages with Outlook other@example.test', list)
  assert.deepEqual(same.ids, [google.id, outlook.id])
  for (const text of [
    'Compare Outlook primary@example.test messages with Slack updates',
    'Compare Gmail secondary-primary@example.test messages with Slack updates',
    'Compare Gmail primary@example.test and Gmail other@example.test messages with Slack updates',
    'Compare Gmail primary@example.test with Google Calendar events',
  ])
    assert.deepEqual(scope(text, list).ids, [], text)
})
