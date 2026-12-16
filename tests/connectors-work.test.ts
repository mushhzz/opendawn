import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { listen } from '../server/app.ts'
import { sourcesFor, needsSources } from '../server/lookup.ts'
import { enqueue } from '../server/intent.ts'
import { mainId } from '../shared/app.ts'
import { appFixture, idle, job } from './harness.ts'
import { workFixture, github, slack, notion, hubspot, calendly } from './work-fixture.ts'
import type { Connector, WorkInput } from '../shared/connectors.ts'
import { accessLabel, availablePlugins, iconFor } from '../src/plugins/registry.ts'

const zone = 'Australia/Melbourne'
const signal = new AbortController().signal

test('GitHub pins the repository, issues signed links for issues and PRs, and never requests code or comments', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = workFixture(t)
  const connected = await kit.connectWork(github)
  assert.equal(connected.name, 'GitHub · weekend/quokka')
  assert.deepEqual(connected.actions, [])
  assert.deepEqual(connected.sources, ['issue'])
  assert.deepEqual(connected.work, { target: 'weekend/quokka', briefs: false })
  assert.equal(iconFor(connected), 'github')
  assert.match(accessLabel(connected), /On request/)
  assert.ok(availablePlugins(kit.list(), 'github').length)
  const result = await kit.search('jacaranda', { kind: 'issue' })
  assert.deepEqual(result.errors, [])
  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.match(item.title, /PR #18/)
  assert.equal(item.from, 'quokka-keeper')
  assert.equal(item.url, 'https://github.com/weekend/quokka/pull/18')
  assert.equal(item.body, undefined)
  assert.match((await kit.detail(item.id)).body!, /open · launch/)
  assert.equal(
    (await kit.search('#12', { kind: 'issue' })).items[0].url,
    'https://github.com/weekend/quokka/issues/12',
  )
  assert.ok(provider.calls.at(-1)!.pathname.endsWith('/issues/12'))
  assert.deepEqual((await kit.search('#1', { kind: 'issue' })).items, [])
  const before = provider.calls.length
  await assert.rejects(() => kit.detail(item.id + '!'), /Invalid source/)
  assert.equal(provider.calls.length, before)
  provider.issueId++
  await assert.rejects(() => kit.detail(item.id), /no longer available/)
  provider.repoId++
  await assert.rejects(() => kit.detail(item.id), /repository at this address changed/)
  assert.match((await kit.recent({ kind: 'issue' })).errors[0].message, /repository at this address changed/)
  kit.disconnect(connected.id)
  await assert.rejects(() => kit.detail(item.id), /no longer available/)
})

test('GitHub supports token-free public reads and follows only its own bounded pages', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const state = workFixture(t)
  state.public = true
  const input = { ...github, token: undefined }
  const connected = await kit.connectWork(input)
  await assert.rejects(() => kit.connectWork(input), /already connected/)
  state.pages = true
  const result = await kit.search('Jacaranda', { connectorId: connected.id })
  assert.deepEqual(result.errors, [])
  assert.match(result.items[0].title, /PR #18/)
  assert.equal(result.truncated, true)
  assert.deepEqual(
    state.calls.filter((url) => url.searchParams.has('page')).map((url) => url.searchParams.get('page')),
    ['1', '2'],
  )
  const earlier = await kit.recent({ kind: 'issue', until: state.date })
  assert.deepEqual(earlier.items, [])
})

test('Slack reads one channel, omits deleted content and refuses a neighboring message after deletion', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const state = workFixture(t)
  const channel = await kit.connectWork(slack)
  assert.deepEqual(channel.sources, ['chat'])
  assert.equal(channel.name, 'Slack · fixture / #preflight')
  const result = await kit.search('Jacaranda', { kind: 'chat' })
  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.equal(item.url, 'https://fixture.slack.com/archives/' + slack.target + '/p' + state.ts.replace('.', ''))
  assert.match(item.snippet, /@U0030 & open checklist/)
  assert.doesNotMatch(JSON.stringify(item), /ignored|sensitive|private removed|Deleted|secret/i)
  const full = await kit.detail(item.id)
  assert.equal(full.body, item.snippet)
  assert.equal(state.calls.at(-1)!.searchParams.get('latest'), state.ts)
  state.slackMoved = true
  await assert.rejects(() => kit.detail(item.id), /no longer available/)
  state.slackMoved = false
  state.pages = true
  const bounds = {
    kind: 'chat' as const,
    from: item.date,
    until: new Date(Date.parse(item.date) + 1).toISOString(),
  }
  const bounded = await kit.recent(bounds)
  assert.equal(bounded.items.length, 1)
  assert.equal(bounded.truncated, true)
  assert.equal((await kit.recent({ kind: 'chat', until: item.date })).items.length, 0)
  assert.equal((await kit.search('zzz', { kind: 'chat' })).items.length, 0)
})

test('Slack rejects a DM, a different channel, an unrelated domain and a nonmember bot', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const state = workFixture(t)
  state.slackDM = true
  await assert.rejects(() => kit.connectWork(slack), /Direct messages/)
  state.slackDM = false
  state.slackChannel = 'C00000'
  await assert.rejects(() => kit.connectWork(slack), /Direct messages/)
  state.slackChannel = slack.target
  state.slackMember = false
  await assert.rejects(() => kit.connectWork(slack), /Invite/)
  state.slackMember = true
  state.slackOrigin = 'https://fixture.slack.com.example.org/'
  await assert.rejects(() => kit.connectWork(slack), /standard slack.com/)
  state.slackError = 'private provider detail'
  await assert.rejects(() => kit.connectWork(slack), /Slack could not read/)
  state.slackError = 'missing_scope'
  await assert.rejects(() => kit.connectWork(slack), /read and history/)
  assert.equal(state.calls.filter((url) => url.pathname.includes('history')).length, 0)
  assert.ok(!kit.list().some((c) => c.kind === 'slack'))
})

test('Notion pins the selected page, strips secrets from links and excludes linked or nested records', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const state = workFixture(t)
  const connected = await kit.connectWork(notion)
  assert.equal(connected.name, 'Notion · Quokka checklist')
  assert.equal(connected.work?.target, state.page)
  const result = await kit.search('Friday', { kind: 'page' })
  assert.deepEqual(result.errors, [])
  assert.equal(result.items.length, 1)
  assert.equal(result.truncated, true)
  const item = await kit.detail(result.items[0].id)
  assert.equal(item.url, 'https://www.notion.so/' + state.page)
  assert.equal(item.body, 'Jacaranda briefing\n[ ] Collect approvals by Friday')
  assert.doesNotMatch(JSON.stringify(item), /private.invalid|Never share|secret|untrusted.invalid/)
  state.notionDate = '2020-01-01T01:00:00.000Z'
  assert.equal((await kit.recent({ connectorId: connected.id })).items.length, 1)
  assert.equal((await kit.recent({ kind: 'page' })).items.length, 0)
  state.notionParent = 'aaaaaaaa-aaaaaaaa-aaaaaaaa-aaaaaaaa'
  await assert.rejects(() => kit.detail(item.id), /outside this page/)
  state.notionDeleted = true
  await assert.rejects(() => kit.detail(item.id), /no longer available/)
})

test('bad targets and credentials are rejected before any request, and provider errors are redacted', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const state = workFixture(t)
  for (const bad of [
    { ...github, target: 'https://github.com.example.org/weekend/quokka' },
    { ...github, target: 'org/..' },
    { ...github, target: 'x/y?token=abc' },
    { ...github, target: 'https://github.com/owner/repo/issues/2' },
    { ...github, token: 'ghp_classic' },
    { ...slack, target: 'D1023456' },
    { ...slack, token: 'xoxp-no-user-token-here' },
    { ...notion, target: 'https://notion.site.example.org/' + state.page },
    { ...notion, target: 'https://account@notion.so/' + state.page },
    { ...notion, token: undefined },
  ] as WorkInput[])
    await assert.rejects(() => kit.connectWork(bad))
  assert.equal(state.calls.length, 0)
  for (const status of [401, 403, 429, 500]) {
    state.status = status
    await assert.rejects(
      () => kit.connectWork(github),
      (e) => {
        assert.doesNotMatch(String(e), /private provider detail|fixtureonly/)
        return true
      },
    )
  }
  state.status = 200
  state.oversize = true
  await assert.rejects(() => kit.connectWork(slack), /too large/)
})

test('work connections are opt-in for briefs and routines, filtered on the server, and never action targets', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const state = workFixture(t)
  const gh = await kit.connectWork(github)
  const chat = await kit.connectWork({ ...slack, briefs: true })
  await kit.connectWork(notion)
  state.calls.length = 0
  const brief = await sourcesFor(kit, job(store, 'Give me my morning brief', 'brief'), zone, signal)
  assert.deepEqual(
    brief.items.map((i) => i.kind),
    ['chat'],
  )
  assert.deepEqual(
    state.calls.map((c) => c.hostname),
    ['slack.com'],
  )
  kit.workBriefs(gh.id, true)
  kit.workBriefs(chat.id, false)
  await assert.rejects(() => kit.detail(brief.items[0].id, signal, true), /disabled for background/)
  const routine = job(store, 'Search Slack for "Jacaranda"')
  routine.scheduled = true
  assert.deepEqual((await sourcesFor(kit, routine, zone, signal)).items, [])
  const callback = await sourcesFor(kit, job(store, 'Check in', 'checkin'), zone, signal)
  assert.deepEqual(
    callback.items.map((i) => i.kind),
    ['issue', 'issue'],
  )
  assert.throws(() =>
    kit.propose({ type: 'create_file', filename: 'no.md', content: 'hello', connectorId: gh.id }),
  )
  assert.throws(() => kit.workBriefs(kit.list().find((c) => c.builtin === 'inbox')!.id, true))
})

test('scoped work searches route chat and file requests without unrelated providers or model credentials', async (t) => {
  const { worker, store, calls } = await appFixture(t)
  const kit = worker.kit
  const state = workFixture(t)
  for (const connection of [github, slack, notion]) await kit.connectWork(connection)
  state.calls.length = 0
  for (const [text, expected] of [
    ['Search my Slack messages for "Jacaranda".', ['chat']],
    ['Show my GitHub issue #12', ['issue']],
    ['Find GitHub issues about Jacaranda', ['issue']],
    ['Find "Jacaranda" in GitHub issues', ['issue']],
    ['Find "Quokka" in my Notion notes', ['page']],
    ['Search GitHub, Slack and Notion for "Jacaranda".', ['issue', 'chat', 'page']],
  ] as const) {
    const result = await sourcesFor(kit, job(store, text), zone, signal)
    assert.deepEqual(
      result.items.map((i) => i.kind),
      expected,
      text,
    )
    assert.ok(result.items.every((i) => i.url?.startsWith('https://')))
    assert.deepEqual(result.errors, [])
  }
  const before = state.calls.length
  for (const text of [
    'Explain GitHub issues',
    'What is Slack?',
    'What are Slack messages?',
    'How do I set up my Slack messages?',
    'Create a fake sample of my Slack messages',
    'Compare Slack and Notion',
    'Make a sample GitHub issue',
    'Do not read my Slack messages',
    'Write a slide about Notion without using my Notion pages.',
  ]) {
    assert.equal(needsSources(job(store, text)), false, text)
  }
  assert.equal(state.calls.length, before)
  const task = enqueue(store, { text: 'Summarize my Slack messages about Jacaranda.', channel: mainId })
  worker.kick()
  await idle(store)
  const reply = store.need('messages', task.id)
  assert.equal(reply.status, 'done', reply.error)
  assert.equal(reply.sources?.[0].kind, 'chat')
  assert.match(reply.sources?.[0].url || '', /fixture\.slack\.com/)
  const prompt = calls.at(-1)!.messages.at(-1)!.content
  assert.match(prompt, /Jacaranda release/)
  assert.doesNotMatch(prompt, /fixtureonly|fictional1234567|Quokka checklist|Jacaranda fix/)
})

test('disconnect and cancellation abort in-flight reads and workspace reset cancels setup', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const provider = workFixture(t)
  const conn = await kit.connectWork(github)
  const wait = () => {
    const { promise, resolve } = Promise.withResolvers<void>()
    provider.pause = (signal) =>
      new Promise((_, reject) => {
        resolve()
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    return promise
  }
  const begun = wait()
  const reading = kit.recent({ kind: 'issue' })
  await begun
  kit.disconnect(conn.id)
  assert.deepEqual((await reading).items, [])
  const controller = new AbortController()
  const starting = wait()
  const connecting = kit.connectWork(slack, controller.signal)
  await starting
  controller.abort()
  await assert.rejects(connecting, /aborted/)
  const pending = wait()
  const candidate = kit.connectWork(notion)
  await pending
  store.atomic(() => kit.resetStorage())
  kit.finishReset()
  await assert.rejects(candidate, /reset/)
  assert.equal(kit.list().length, 1)
})

test('loopback API returns public metadata without saving or exporting plaintext credentials', async (t) => {
  const { server, dir } = await appFixture(t)
  const origin = await listen(server)
  workFixture(t, origin)
  const post = (path: string, body: unknown) =>
    fetch(origin + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OpenDawn': '1', Origin: origin },
      body: JSON.stringify(body),
    })
  const failed = await post('connectors/work', { ...github, unexpected: true })
  assert.equal(failed.status, 400)
  for (const connection of [github, slack, notion, hubspot, calendly]) {
    const response = await post('connectors/work', connection)
    const metadata = (await response.json()) as Connector
    assert.equal(response.status, 200, JSON.stringify(metadata))
    assert.doesNotMatch(JSON.stringify(metadata), /fixtureonly|fictional1234567/)
    const change = await post('connectors/work/' + metadata.id + '/briefs', { briefs: true })
    assert.equal(((await change.json()) as Connector).work?.briefs, true)
    const result = await post('sources', { kind: metadata.sources[0], query: 'Jacaranda' })
    assert.equal(result.status, 200)
    const items = (await result.json()).items
    assert.ok(items[0].url)
    assert.equal((await post('sources/detail', { id: items[0].id })).status, 200)
  }
  const state = await (await fetch(origin + '/api/state')).text()
  for (const token of [github.token!, slack.token!, notion.token!, hubspot.token!, calendly.token!]) {
    assert.ok(!state.includes(token))
    for (const filename of ['opendawn.sqlite', 'opendawn.sqlite-wal'])
      assert.ok(!readFileSync(join(dir, filename)).includes(token))
  }
})
