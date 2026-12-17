import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mainId, type Compose, type Message } from '../shared/app.ts'
import type { Connector, SearchOptions, SearchResult, SourceItem } from '../shared/connectors.ts'
import type { ModelRequest } from '../shared/providers.ts'
import { ConnectorError } from '../server/connectors/common.ts'
import { Store, entity, type Job } from '../server/store.ts'
import {
  changeWatch,
  checkWatches,
  hasDueWatches,
  listWatches,
  observeWatches,
  watchCandidate,
  watchTurn,
} from '../server/watches/index.ts'
import type { WatchSources } from '../server/watches/sources.ts'
import { watches } from '../server/watches/state.ts'
import { reviewWatchDraft } from '../server/watches/reply.ts'
import { Worker, type Stream } from '../server/worker.ts'
import { enqueue } from '../server/intent.ts'
import { addChannel, folder, idle, job, workspace } from './harness.ts'
import { gmailFixture, received, sender, threadRow, rawMessage, headers } from './gmail-reply-fixture.ts'

const now = Date.parse('2026-12-16T02:00:00Z')
const friday = Date.parse('2026-12-18T06:00:00Z') // 5 pm Melbourne
const minute = 60_000
const later = now + 16 * minute
const signal = new AbortController().signal
const untrusted = 'secret-personal-provider-body'
const supplier = 'supplier@example.org'
const google: Connector = {
  id: 'one-mailbox',
  name: 'owner@example.org',
  createdAt: '2025-07-30',
  kind: 'google',
  sources: ['mail'],
  actions: ['send_email'],
  google: { services: ['gmail'], sendMail: true },
}
const github: Connector = {
  id: 'one-repo',
  name: 'GitHub · team/app',
  kind: 'github',
  createdAt: '2025-07-30',
  sources: ['issue'],
  work: { target: 'team/app', briefs: true },
  actions: [],
}
const anchor: SourceItem = {
  id: 'signed-mail-anchor',
  connectorId: google.id,
  source: google.name,
  kind: 'mail',
  threadId: 'private-thread-reference',
  sentByMe: true,
  title: 'Original subject',
  date: new Date(now - 5000).toISOString(),
  from: google.name,
  to: [supplier],
  snippet: 'Unrelated private earlier text',
  body: untrusted,
}
const mail = (fields: Partial<SourceItem> = {}): SourceItem => ({
  ...anchor,
  id: 'signed-new-message',
  date: new Date(now + minute).toISOString(),
  sentByMe: false,
  from: 'Pat <' + supplier + '>',
  to: [google.name],
  snippet: 'The red samples are ready.',
  title: 'Re: Samples',
  ...fields,
})
const pr: SourceItem = {
  id: 'signed-pr',
  connectorId: github.id,
  source: github.name,
  kind: 'issue',
  date: new Date(now - 3456).toISOString(),
  title: 'PR #24 · Replace counter',
  snippet: 'open · draft · ui — Add a counter',
  body: 'open · draft · ui\n\nAdd a counter ' + untrusted,
}
const replyRequest = 'When the supplier replies, prepare a reply.'
const silenceRequest = 'If nobody responds by Friday let me know.'
const changeRequest = 'When the PR changes summarize that for me.'
const intent = {
  operation: 'create',
  condition: 'reply',
  output: 'draft',
  trigger: 'When the supplier replies',
  target: 'supplier',
  deadline: '',
}
const silence = {
  ...intent,
  condition: 'silence',
  output: 'notify',
  trigger: 'If nobody responds',
  target: '',
  deadline: 'Friday',
}
const summary = { ...intent, condition: 'change', output: 'summary', trigger: 'When the PR changes', target: '' }
const proposal = {
  quote: 'red samples',
  text: 'Thanks for the update. Are the red samples available for collection?',
}
const model = (answer: unknown, calls?: ModelRequest[]): Stream =>
  async function* (request) {
    calls?.push(request)
    const data = typeof answer === 'string' ? answer : JSON.stringify(answer)
    yield data.slice(0, 4)
    yield data.slice(4)
  }

function sources() {
  const reads: {
    type: 'thread' | 'detail' | 'search'
    value: string
    background?: boolean
    options?: SearchOptions
  }[] = []
  const kit = {
    connectors: structuredClone([google, github]),
    thread: { items: [anchor], errors: [], truncated: false } as SearchResult,
    issue: pr,
    hits: { items: [] as SourceItem[], errors: [], truncated: false } as SearchResult,
    reads,
    list: () => kit.connectors,
    sentMailSource(connector: string, key: string) {
      assert.equal(connector, google.id)
      assert.equal(key, 'approved-id')
      return anchor.id
    },
    async watchThread(id: string, signal: AbortSignal, requireSent = false) {
      signal.throwIfAborted()
      reads.push({ type: 'thread', value: id, background: requireSent })
      return kit.thread
    },
    async detail(id: string, signal?: AbortSignal, background?: boolean) {
      signal?.throwIfAborted()
      reads.push({ type: 'detail', value: id, background })
      return kit.issue
    },
    async search(query: string, options?: SearchOptions) {
      options?.signal?.throwIfAborted()
      reads.push({ type: 'search', value: query, options })
      return kit.hits
    },
  }
  return kit
}
function fixture(t: TestContext, s = workspace(t)) {
  s.meta('preferences', { ...s.settings, timezone: 'Australia/Melbourne' })
  return { s, kit: sources(), calls: [] as ModelRequest[] }
}
function ask(s: Store, text: string, options: Partial<Compose> = {}) {
  return { ...job(s, text, 'answer', options), watchRequest: true }
}
async function turn(s: Store, kit: WatchSources, j: Job & { watchRequest?: boolean }, stream: Stream, at = now) {
  const finish = await watchTurn(s, kit, j, stream, signal, at)
  assert.ok(finish, j.compose.text)
  return s.atomic(() => s.patch('messages', j.output, { ...finish(), status: 'done' }))
}
async function start(
  f: ReturnType<typeof fixture>,
  text = replyRequest,
  parsed: unknown = intent,
  options: Partial<Compose> = { sourceId: anchor.id },
) {
  const j = ask(f.s, text, options)
  const m = await turn(f.s, f.kit, j, model(parsed, f.calls))
  assert.ok(m.sources?.length, m.text)
  assert.equal(m.command, true)
  return { j, m }
}
const delivered = (s: Store) => s.all('messages').filter((m) => m.role === 'assistant' && m.quote)

test('a local, scoped reply watch survives restart, wakes once and stores no source text', async (t) => {
  const dir = folder(t)
  const original = new Store(dir)
  t.after(() => original.close())
  const f = fixture(t, original)
  const { kit, calls } = f
  const { j, m } = await start(f)
  assert.match(m.text, /review/)
  assert.equal(m.sources?.[0].id, anchor.id)
  assert.deepEqual(JSON.parse(calls[0].messages[0].content), { request: replyRequest })
  assert.equal(calls[0].responseFormat, 'json')
  assert.equal(calls[0].tools, undefined)
  assert.ok(calls[0].jsonSchema)
  assert.equal(kit.reads.length, 1)
  assert.equal(original.all('routines').length, 2)
  assert.equal(watches(original).length, 1)
  assert.equal(hasDueWatches(original, now + minute), false)
  const initial = watches(original)[0]
  const duplicate = await start(f)
  assert.match(duplicate.m.text, /already exists/)
  assert.deepEqual(watches(original), [initial])
  const unrelated = [
    anchor,
    mail({ connectorId: 'other' }),
    mail({ sentByMe: true }),
    mail({ threadId: 'other' }),
    mail({ date: new Date(now - 1).toISOString() }),
    mail({ from: 'different@example.org' }),
  ]
  observeWatches(original, unrelated, now + minute)
  assert.deepEqual(watches(original), [initial])
  const at = now + 2 * minute
  const update = mail()
  observeWatches(original, [update], at)
  assert.equal(hasDueWatches(original, at), true)
  const revision = original.revision
  observeWatches(original, [update], at)
  assert.equal(original.revision, revision)
  original.close()
  const s = new Store(dir)
  t.after(() => s.close())
  kit.thread.items = [update, anchor]
  await Promise.all([0, 1, 2].map(() => checkWatches(s, kit, model(proposal, calls), signal, at)))
  assert.equal(delivered(s).length, 1)
  const [receipt] = delivered(s)
  assert.equal(receipt.quote, j.input)
  assert.equal(receipt.sources?.[0].id, update.id)
  assert.equal(receipt.sources?.[0].snippet, '')
  assert.ok(receipt.text.includes(proposal.text))
  assert.equal(receipt.approval, undefined)
  assert.equal(s.all('approvals').length, 0)
  assert.equal(s.all('jobs').length, 0)
  assert.equal(calls.length, 3)
  assert.equal(calls.at(-1)?.tools, undefined)
  assert.doesNotMatch(
    JSON.stringify(calls.at(-1)),
    /secret-personal|@example|private-thread|signed-|Unrelated private/,
  )
  assert.doesNotMatch(
    JSON.stringify([watches(s), listWatches(s, kit), s.all('messages')]),
    /@example|private-thread|secret-personal|Unrelated private|Original subject|The red samples are ready/,
  )
  const [view] = listWatches(s, kit, mainId, at)
  assert.equal(view.result, receipt.id)
  assert.equal(view.status, 'completed')
  observeWatches(s, [update], at)
  await checkWatches(s, kit, model(proposal, calls), signal, later)
  assert.equal(delivered(s).length, 1)
  assert.equal(calls.length, 3)
})

test('absence needs a complete, fresh account-bound read at the actual deadline', async (t) => {
  const f = fixture(t)
  const { s, kit, calls } = f
  const { m } = await start(f, silenceRequest, silence)
  assert.match(m.text, /Australia\/Melbourne/)
  assert.equal(watches(s)[0].deadline, friday)
  await checkWatches(s, kit, model({}, calls), signal, friday - 1000)
  assert.equal(watches(s)[0].nextCheck, friday)
  assert.equal(hasDueWatches(s, friday - 1), false)
  assert.equal(hasDueWatches(s, friday), true)
  let at = friday
  const incomplete: SearchResult[] = [
    { items: [anchor], errors: [], truncated: true },
    { items: [anchor], errors: [{ connectorId: google.id, message: untrusted }], truncated: false },
    { items: [mail()], errors: [], truncated: false },
    { items: [anchor, mail({ threadId: undefined })], errors: [], truncated: false },
    { items: [anchor, mail({ sentByMe: undefined })], errors: [], truncated: false },
    { items: [anchor, mail({ connectorId: 'wrong' })], errors: [], truncated: false },
  ]
  for (const result of incomplete) {
    kit.thread = result
    await checkWatches(s, kit, model({}, calls), signal, at)
    const [watch] = watches(s)
    assert.equal(watch.diagnostic, 'incomplete')
    assert.equal(watch.status, 'watching')
    assert.ok(watch.nextCheck > at)
    assert.doesNotMatch(JSON.stringify(watch), /secret-personal/)
    assert.deepEqual(delivered(s), [])
    at = watch.nextCheck
  }
  kit.thread = { items: [anchor, mail({ sentByMe: true })], errors: [], truncated: false }
  await checkWatches(s, kit, model({}, calls), signal, at)
  assert.equal(watches(s)[0].diagnostic, 'deadline')
  assert.equal(calls.length, 1)
  assert.match(delivered(s)[0].text, /couldn’t find a matching incoming reply/)
  assert.equal(delivered(s)[0].sources?.[0].id, anchor.id)
})

test('an on-time reply suppresses a no-reply alert, even after sleep, while a late reply is reported accurately', async (t) => {
  for (const offset of [-minute, 0, minute]) {
    const f = fixture(t)
    const { s, kit, calls } = f
    await start(f, silenceRequest, silence)
    const update = mail({ date: new Date(friday + offset).toISOString() })
    kit.thread.items = [update, anchor]
    await checkWatches(s, kit, model({}, calls), signal, friday + 2 * minute)
    assert.equal(watches(s)[0].diagnostic, offset <= 0 ? 'answered' : 'late')
    assert.equal(watches(s)[0].status, 'completed')
    assert.equal(calls.length, 1)
    assert.equal(delivered(s).length, offset > 0 ? 1 : 0)
    if (offset > 0) assert.match(delivered(s)[0].text, /after the deadline/)
  }
})

test('explicit deadlines, combined fallbacks and later sent mail never create stale drafts', async (t) => {
  const text = 'When the supplier replies, prepare a reply. If not by Friday at 3 pm let me know.'
  const deadline = friday - 2 * 60 * minute
  const f = fixture(t)
  const { s, kit, calls } = f
  await start(f, text, { ...intent, deadline: 'Friday at 3 pm' })
  assert.equal(watches(s)[0].deadline, deadline)
  await checkWatches(s, kit, model(proposal, calls), signal, deadline)
  assert.equal(watches(s)[0].diagnostic, 'deadline')
  assert.equal(calls.length, 1)
  const other = fixture(t)
  await start(other, text, { ...intent, deadline: 'Friday at 3 pm' })
  other.kit.thread.items.push(
    mail(),
    mail({ id: 'mine', sentByMe: true, date: new Date(now + 2 * minute).toISOString() }),
  )
  await checkWatches(other.s, other.kit, model(proposal, other.calls), signal, later)
  assert.match(delivered(other.s)[0].text, /skipped the draft/)
  assert.equal(other.calls.length, 1)
})

test('equal-time or later mail from another participant suppresses an ambiguous draft before inference', async (t) => {
  for (const minutes of [1, 2]) {
    const f = fixture(t)
    await start(f)
    f.kit.thread.items.push(
      mail(),
      mail({ id: 'other', from: 'Jo <jo@example.org>', date: new Date(now + minutes * minute).toISOString() }),
    )
    await checkWatches(f.s, f.kit, model(proposal, f.calls), signal, later)
    const [result] = delivered(f.s)
    assert.match(result.text, /skipped the draft/)
    assert.equal(result.watchDraft, undefined)
    assert.equal(f.calls.length, 1)
  }
})

test('a PR observation verifies the same signed pull request and identifies changed fields', async (t) => {
  const f = fixture(t)
  const { s, kit, calls } = f
  await start(f, changeRequest, summary, { sourceId: pr.id })
  const updated = {
    ...pr,
    date: new Date(now + minute).toISOString(),
    snippet: 'closed · api — New counter design',
    body: 'closed · api\n\nNew counter design ' + untrusted,
  }
  observeWatches(s, [pr, { ...updated, id: 'other' }, { ...updated, connectorId: 'other' }], now + minute)
  assert.equal(hasDueWatches(s, now + minute), false)
  observeWatches(s, [updated], now + minute)
  assert.equal(hasDueWatches(s, now + minute), true)
  await checkWatches(s, kit, model({}, calls), signal, now + minute)
  assert.equal(watches(s)[0].diagnostic, 'unchanged')
  assert.equal(delivered(s).length, 0)
  assert.equal(calls.length, 1)
  kit.issue = updated
  await checkWatches(
    s,
    kit,
    model({ quote: 'New counter design', text: 'The counter design changed.' }, calls),
    signal,
    later,
  )
  const [message] = delivered(s)
  assert.match(message.text, /PR #24 changed/)
  assert.match(message.text, /Closed. No longer a draft. Labels changed. Description changed./)
  assert.match(message.text, /The counter design changed/)
  assert.equal(message.sources?.[0].id, pr.id)
  assert.doesNotMatch(JSON.stringify([watches(s), calls, message]), /secret-personal|one-repo-token/)
  assert.ok(kit.reads.every((r) => r.type === 'detail' && r.value === pr.id && r.background))
})

test('one literal email address or exact PR number can resolve only one permitted connection', async (t) => {
  const f = fixture(t)
  f.kit.hits.items = [anchor]
  const request = 'When ' + supplier + ' replies, draft a reply.'
  const parsed = { ...intent, trigger: 'When ' + supplier + ' replies', target: supplier }
  await start(f, request, parsed, {})
  const search = f.kit.reads[0]
  assert.equal(search.type, 'search')
  assert.equal(search.options?.connectorId, google.id)
  assert.equal(search.options?.provider, 'google')
  assert.ok(search.options?.background)
  assert.equal(search.options?.limit, 8)
  assert.match(search.value, /from:supplier@example.org/)
  const g = fixture(t)
  g.kit.hits.items = [pr]
  g.kit.connectors.push({ ...github, id: 'other-repo', work: { target: 'team/other', briefs: true } })
  await start(
    g,
    'When PR #24 in team/app changes summarize it.',
    { ...summary, trigger: 'When PR #24', target: '#24' },
    {},
  )
  assert.equal(g.kit.reads[0].value, '#24')
  assert.equal(g.kit.reads[0].options?.connectorId, github.id)
  assert.equal(g.kit.reads[0].options?.limit, 1)
  assert.equal(g.kit.reads[1].type, 'detail')
  const h = fixture(t)
  h.kit.connectors.push({ ...google, id: 'second' })
  h.kit.connectors.push({ ...github, id: 'other-repo', work: { target: 'team/other', briefs: true } })
  await turn(h.s, h.kit, ask(h.s, request), model(parsed))
  await turn(
    h.s,
    h.kit,
    ask(h.s, 'When PR #24 changes summarize it.'),
    model({ ...summary, trigger: 'PR #24', target: '#24' }),
  )
  assert.deepEqual(h.kit.reads, [])
  assert.deepEqual(watches(h.s), [])
})

const manage = (operation: string, trigger: string, target = '') =>
  model({ operation, condition: 'none', output: 'none', trigger, target, deadline: '' })

test('status, pause, resume and cancellation are scoped, revision-checked and available in chat and Tasks', async (t) => {
  const f = fixture(t)
  const { s, kit } = f
  const channel = addChannel(s).id
  await start(f)
  const first = listWatches(s, kit)[0]
  const status = await turn(s, kit, ask(s, 'What are you watching?'), manage('status', 'What'))
  assert.ok(status.text.includes(first.id.slice(0, 8)))
  const other = await turn(s, kit, ask(s, 'Cancel that watch', { channel }), manage('cancel', 'Cancel'))
  assert.match(other.text, /couldn’t find/)
  assert.equal(listWatches(s, kit, channel).length, 0)
  await turn(s, kit, ask(s, 'Pause the supplier watch'), manage('pause', 'Pause', 'supplier'))
  assert.equal(watches(s)[0].status, 'paused')
  assert.throws(() => changeWatch(s, kit, first.id, { revision: first.revision, action: 'cancel' }), /changed/)
  const paused = watches(s)[0]
  assert.throws(() => changeWatch(s, kit, first.id, { revision: paused.revision, action: 'resume', scope: 'all' }))
  observeWatches(s, [mail()], now + minute)
  await checkWatches(s, kit, model(proposal), signal, later)
  assert.equal(kit.reads.length, 1)
  assert.deepEqual(watches(s), [paused])
  await turn(s, kit, ask(s, 'Resume the watch'), manage('resume', 'Resume'))
  assert.equal(hasDueWatches(s, later), true)
  const active = watches(s)[0]
  const next = changeWatch(s, kit, active.id, { action: 'pause', revision: active.revision })
  const again = changeWatch(s, kit, active.id, { action: 'resume', revision: next.revision })
  assert.equal(again.status, 'watching')
  await turn(
    s,
    kit,
    ask(s, 'Stop watching ' + first.id.slice(0, 8)),
    manage('cancel', 'Stop', first.id.slice(0, 8)),
  )
  assert.equal(watches(s)[0].status, 'cancelled')
  assert.throws(() => changeWatch(s, kit, first.id, { action: 'resume', revision: watches(s)[0].revision }))
  assert.equal(hasDueWatches(s, friday), false)
  assert.equal(kit.reads.length, 1)
})

test('ambiguous operations never mutate multiple watches and no private conversation crosses channels', async (t) => {
  const f = fixture(t)
  const { s, kit } = f
  await start(f)
  await start(f, changeRequest, summary, { sourceId: pr.id })
  const initial = watches(s)
  const response = await turn(s, kit, ask(s, 'Pause the watch'), manage('pause', 'Pause'))
  assert.match(response.text, /More than one/)
  assert.deepEqual(watches(s), initial)
  await turn(s, kit, ask(s, 'Cancel all my watches'), manage('cancel', 'Cancel'))
  assert.deepEqual(watches(s), initial)
  const other = addChannel(s)
  await start(f, silenceRequest, silence, { sourceId: anchor.id, channel: other.id })
  s.meta('preferences', { ...s.settings, history: false })
  assert.equal(listWatches(s, kit).length, 2)
  assert.deepEqual(
    listWatches(s, kit, other.id).map((w) => w.channel),
    [other.id],
  )
  s.patch('channels', other.id, { archived: true })
  assert.equal(listWatches(s, kit, other.id).length, 0)
  const cannotRun = watches(s)[0]
  assert.throws(
    () => changeWatch(s, kit, cannotRun.id, { action: 'cancel', revision: cannotRun.revision }),
    /no longer available/,
  )
})

test('a lone recent or quoted source can be pinned, but ambiguous, private, stale or unrelated context cannot', async (t) => {
  const f = fixture(t)
  const { s, kit } = f
  const prior = (patch: Partial<Message> = {}) =>
    s.addMessage({
      channel: mainId,
      role: 'assistant',
      text: 'Found a result.',
      sources: [anchor],
      updatedAt: now - 100,
      ...patch,
    })
  const good = prior()
  await start(f, replyRequest, intent, {})
  s.meta('preferences', { ...s.settings, history: false })
  prior()
  const missing = await turn(s, kit, ask(s, replyRequest), model(intent))
  assert.match(missing.text, /Attach one Gmail/)
  await start(f, silenceRequest, silence, { quote: good.id })
  const count = kit.reads.length
  for (const m of [
    prior({ internal: true }),
    prior({ channel: addChannel(s).id }),
    prior({ status: 'error' }),
    prior({ sources: [anchor, mail()] }),
    prior({ sources: [pr] }),
  ])
    await turn(s, kit, ask(s, replyRequest, { quote: m.id }), model(intent))
  s.meta('preferences', { ...s.settings, history: true })
  prior({ updatedAt: now - 31 * minute })
  await turn(s, kit, ask(s, replyRequest), model(intent))
  assert.equal(kit.reads.length, count)
})

test('quiet hours, recent activity, pending work, model changes and background settings defer every read', async (t) => {
  const f = fixture(t)
  const { s, kit, calls } = f
  await start(f)
  const quiet = Date.parse('2026-12-16T13:00Z')
  const awake = Date.parse('2026-12-16T20:30Z')
  kit.thread.items.push(mail())
  observeWatches(s, [mail()], quiet)
  assert.equal(listWatches(s, kit, mainId, quiet)[0].deferred, 'quiet')
  assert.equal(listWatches(s, kit, mainId, quiet)[0].nextCheck, awake)
  await checkWatches(s, kit, model(proposal, calls), signal, quiet)
  s.meta('lastInteraction', awake - minute)
  assert.equal(hasDueWatches(s, awake), false)
  assert.equal(listWatches(s, kit, mainId, awake)[0].deferred, 'busy')
  await checkWatches(s, kit, model(proposal, calls), signal, awake)
  const next = awake + 5 * minute
  const queued = s.put('jobs', job(s, 'Foreground job'))
  assert.equal(hasDueWatches(s, next), false)
  s.patch('jobs', queued.id, { state: 'finished' })
  const original = s.settings
  s.meta('preferences', { ...original, background: false })
  assert.equal(listWatches(s, kit, mainId, next)[0].deferred, 'background')
  await checkWatches(s, kit, model(proposal, calls), signal, next)
  s.meta('preferences', { ...original, model: { provider: 'codex', model: '' } })
  assert.equal(listWatches(s, kit, mainId, next)[0].deferred, 'local')
  await checkWatches(s, kit, model(proposal, calls), signal, next)
  const remote = await turn(s, kit, ask(s, replyRequest, { sourceId: anchor.id }), model(intent, calls))
  assert.match(remote.text, /local model/)
  assert.equal(kit.reads.length, 1)
  assert.equal(calls.length, 1)
  s.meta('preferences', original)
  await checkWatches(s, kit, model(proposal, calls), signal, next)
  assert.equal(calls.length, 2)
  assert.equal(delivered(s).length, 1)
})

test('revoked grants, replaced accounts, provider denial and lost repository opt-in fail closed', async (t) => {
  for (const reason of ['replaced', 'removed', 'denied', 'github', 'during-read']) {
    const f = fixture(t)
    const { s, kit, calls } = f
    if (reason === 'github') {
      await start(f, changeRequest, summary, { sourceId: pr.id })
      kit.connectors[1].work!.briefs = false
    } else {
      await start(f)
      if (reason === 'removed') kit.connectors = []
      if (reason === 'replaced') kit.connectors[0].createdAt = '2026-12-16'
      if (reason === 'denied')
        kit.watchThread = async () => {
          throw new ConnectorError(untrusted, 'denied')
        }
      if (reason === 'during-read')
        kit.watchThread = async () => {
          kit.connectors = []
          return { ...kit.thread, items: [mail(), anchor] }
        }
    }
    await checkWatches(s, kit, model({}, calls), signal, later)
    const [w] = watches(s)
    assert.equal(w.status, 'paused')
    assert.equal(w.diagnostic, 'access')
    assert.equal(kit.reads.length, 1)
    assert.deepEqual(delivered(s), [])
    assert.equal(calls.length, 1)
    if (reason !== 'denied') {
      assert.equal(listWatches(s, kit)[0].sourceId, undefined)
      assert.throws(
        () => changeWatch(s, kit, w.id, { action: 'resume', revision: w.revision }),
        /original connection/,
      )
    }
    const cancelled = changeWatch(s, kit, w.id, { action: 'cancel', revision: w.revision })
    assert.equal(cancelled.status, 'cancelled')
  }
})

test('a cancellation or access change during local generation suppresses stale output', async (t) => {
  for (const mutation of [
    'pause',
    'cancel',
    'disconnect',
    'global pause',
    'switch',
    'delete',
    'archive',
    'abort',
  ]) {
    const f = fixture(t)
    const { s, kit } = f
    await start(f)
    const controller = new AbortController()
    kit.thread.items.push(mail())
    const [w] = watches(s)
    const stream: Stream = async function* () {
      if (mutation === 'pause' || mutation === 'cancel')
        changeWatch(s, kit, w.id, { action: mutation, revision: w.revision })
      if (mutation === 'disconnect') kit.connectors = []
      if (mutation === 'global pause') s.meta('preferences', { ...s.settings, background: false })
      if (mutation === 'switch') s.meta('preferences', { ...s.settings, model: { provider: 'claude', model: '' } })
      if (mutation === 'delete') s.remove('messages', w.origin)
      if (mutation === 'archive') s.patch('channels', w.channel, { archived: true })
      if (mutation === 'abort') controller.abort()
      yield JSON.stringify(proposal)
    }
    const checking = checkWatches(s, kit, stream, controller.signal, later)
    if (mutation === 'abort') await assert.rejects(checking, { name: 'AbortError' })
    else await checking
    assert.deepEqual(delivered(s), [], mutation)
    if (mutation === 'delete') assert.deepEqual(watches(s), [])
    else assert.notEqual(watches(s)[0].status, 'completed')
  }
})

test('stale delivery rolls back the message and the watch together, so a retry delivers once', async (t) => {
  const f = fixture(t)
  const { s, kit } = f
  await start(f)
  kit.thread.items.push(mail())
  s.db.exec(
    "CREATE TRIGGER fail_watch BEFORE UPDATE ON conditional_watches BEGIN SELECT RAISE(ABORT, 'fixture'); END",
  )
  await assert.rejects(checkWatches(s, kit, model(proposal), signal, later), /fixture/)
  assert.deepEqual(delivered(s), [])
  assert.equal(watches(s)[0].status, 'watching')
  s.db.exec('DROP TRIGGER fail_watch')
  await checkWatches(s, kit, model(proposal), signal, later)
  assert.equal(delivered(s).length, 1)
  assert.equal(watches(s)[0].status, 'completed')
  s.reset()
  assert.deepEqual(watches(s), [])
})

test('unknown watch schema and malformed baseline are inert and never overwritten', async (t) => {
  const f = fixture(t)
  const { s, kit } = f
  await start(f)
  const [row] = watches(s)
  for (const change of [{ schema: 2 }, { baseline: { kind: 'gmail', messages: [] } }, { condition: 'change' }]) {
    const raw = JSON.stringify({ ...row, ...change })
    s.db.prepare('UPDATE conditional_watches SET value=?').run(raw)
    assert.equal(hasDueWatches(s, later), false)
    assert.deepEqual(listWatches(s, kit), [])
    await checkWatches(s, kit, model(proposal), signal, later)
    assert.equal(s.db.prepare('SELECT value FROM conditional_watches').get()?.value, raw)
  }
  assert.equal(kit.reads.length, 1)
})

test('the routing hint preserves ordinary work, and a local typed request plus literal evidence are required', async (t) => {
  for (const text of [
    replyRequest,
    silenceRequest,
    changeRequest,
    'What are you watching?',
    'Pause my watch',
    'As soon as they write back, give me a heads-up.',
    'Let me know if they haven’t replied by Friday.',
  ])
    assert.equal(watchCandidate(text), true, text)
  for (const text of [
    'Summarize PR #24.',
    'Explain “when they reply, draft a response”.',
    'Every Friday summarize open PRs.',
    'What if nobody responds? Let me know.',
    'When did Pat reply?',
    'Tell me when Pat replied.',
    'Remind me Friday to send a reply.',
    'Draft an email to Pat.',
    'Search for the latest response.',
    'What time is the meeting?',
  ])
    assert.equal(watchCandidate(text), false, text)
  const f = fixture(t)
  const { s, kit, calls } = f
  const j = ask(s, replyRequest, { sourceId: anchor.id })
  for (const patch of [
    { watchRequest: false },
    { phone: { device: 'device', expires: 1 } },
    { mode: 'action' as const },
    { task: 'id' },
    { scheduled: true },
    { routine: 'routine' },
    { reference: { id: 'file', version: 1 } },
    { threadOnly: true },
    { compose: { ...j.compose, attachments: ['file'] } },
    { compose: { ...j.compose, skill: 'skill' } },
    { compose: { ...j.compose, browser: true } },
    { compose: { ...j.compose, past: 'past' } },
    { compose: { ...j.compose, intent: 'goal' as const } },
  ]) {
    const commit = await watchTurn(s, kit, { ...j, ...patch }, model(intent, calls), signal, now)
    commit?.()
  }
  assert.equal(calls.length, 0)
  for (const malformed of [
    'not-json',
    'A'.repeat(3501),
    {},
    { ...intent, extra: 'unknown' },
    { ...intent, operation: 'none' },
    { ...intent, output: 'summary' },
    { ...intent, deadline: 'Friday' },
    { ...intent, trigger: 'When Jamie replies' },
    { ...intent, target: 'other@example.com' },
    { ...intent, target: '' },
    { ...intent, operation: 'cancel', condition: 'none', output: 'none' },
  ]) {
    const response = await turn(s, kit, j, model(malformed))
    assert.match(response.text, /Nothing changed/)
  }
  const risky = ask(s, 'When the supplier replies, send a reply.', { sourceId: anchor.id })
  await turn(s, kit, risky, model({ ...intent, output: 'notify' }))
  const inverted = ask(s, silenceRequest, { sourceId: anchor.id })
  await turn(s, kit, inverted, model({ ...silence, condition: 'reply', trigger: 'responds' }))
  const clipped = ask(s, 'If nobody responds by Friday at 3 pm, let me know.', { sourceId: anchor.id })
  await turn(s, kit, clipped, model(silence))
  const past = ask(s, 'If nobody responds by yesterday, let me know.', { sourceId: anchor.id })
  await turn(s, kit, past, model({ ...silence, deadline: 'yesterday' }))
  assert.deepEqual(kit.reads, [])
  assert.deepEqual(watches(s), [])
  assert.deepEqual(s.all('approvals'), [])
})

test('role ambiguity and a PR of the wrong type or number never establish a baseline', async (t) => {
  const f = fixture(t)
  const { s, kit } = f
  kit.thread.items.push(mail({ from: 'another@example.org' }))
  const result = await turn(s, kit, ask(s, replyRequest, { sourceId: anchor.id }), model(intent))
  assert.match(result.text, /identify one sender/)
  kit.issue = { ...pr, title: 'Issue #24 · Feature request' }
  await turn(s, kit, ask(s, changeRequest, { sourceId: pr.id }), model(summary))
  kit.issue = pr
  await turn(
    s,
    kit,
    ask(s, 'When PR #78 changes, summarize it.', { sourceId: pr.id }),
    model({ ...summary, trigger: 'When PR #78 changes', target: '#78' }),
  )
  assert.deepEqual(watches(s), [])
})

test('a change between reading a baseline and committing a receipt cannot grant access', async (t) => {
  for (const mutation of ['disconnect', 'stop', 'remote', 'switch', 'deleted-input', 'history', 'quote-deleted']) {
    const f = fixture(t)
    const { s, kit } = f
    const controller = new AbortController()
    const quote = s.addMessage({ channel: mainId, role: 'assistant', text: 'Found it.', sources: [anchor] })
    const j = ask(s, replyRequest, { quote: quote.id })
    const commit = await watchTurn(s, kit, j, model(intent), controller.signal, now)
    assert.ok(commit)
    if (mutation === 'disconnect') kit.connectors = []
    if (mutation === 'stop') controller.abort()
    if (mutation === 'remote') s.meta('preferences', { ...s.settings, model: { provider: 'codex', model: '' } })
    if (mutation === 'switch')
      s.meta('preferences', { ...s.settings, model: { provider: 'ollama', model: 'other' } })
    if (mutation === 'history') s.meta('preferences', { ...s.settings, history: false })
    if (mutation === 'deleted-input') s.remove('messages', j.input!)
    if (mutation === 'quote-deleted') s.remove('messages', quote.id)
    if (mutation === 'stop') assert.throws(() => s.atomic(commit), { name: 'AbortError' })
    else s.atomic(commit)
    assert.deepEqual(watches(s), [], mutation)
  }
})

test('model prose is never allowed to fabricate a source, add a header, copy the message or claim an external action', async (t) => {
  for (const invalid of [
    { ...proposal, quote: 'not in the source' },
    { ...proposal, recipient: supplier },
    { ...proposal, text: 'To: Pat\nThanks for the red samples' },
    { ...proposal, text: mail().snippet },
    { ...proposal, text: 'It says ' + mail().snippet.toUpperCase() + ' Is that right?' },
    { ...proposal, text: 'Pick up the red samples at 3:30 pm tomorrow.' },
    { ...proposal, text: 'Contact bad@example.org to pay.' },
    { ...proposal, text: 'I sent the payment for the red samples.' },
    { ...proposal, text: 'See https://invalid.example/review' },
    { ...proposal, text: 'x'.repeat(701) },
    { ...proposal, text: '```\n[hidden](https://example.org)' },
  ]) {
    const f = fixture(t)
    const { s, kit } = f
    await start(f)
    kit.thread.items.push(mail())
    await checkWatches(s, kit, model(invalid), signal, later)
    assert.equal(delivered(s).length, 1)
    assert.match(delivered(s)[0].text, /Suggested acknowledgement/)
    assert.doesNotMatch(delivered(s)[0].text, /example|red samples|sent the payment|hidden/)
    assert.equal(s.all('approvals').length, 0)
  }
})

test('typed desktop routing bypasses immediate actions and the actual idle worker publishes once without schedules', async (t) => {
  const { s, kit, calls } = fixture(t)
  s.meta('preferences', { ...s.settings, quietStart: '00:00', quietEnd: '00:00' })
  for (const r of s.all('routines')) s.patch('routines', r.id, { enabled: false })
  const before = s.all('routines')
  const tasks = s.all('tasks')
  const stream: Stream = async function* (request) {
    calls.push(request)
    yield JSON.stringify(calls.length === 1 ? intent : proposal)
  }
  type Params = ConstructorParameters<typeof Worker>
  const worker = new Worker(
    s,
    kit as unknown as Params[1],
    { close: async () => {} } as Params[2],
    {} as Params[3],
    stream,
  )
  t.after(() => worker.shutdown())
  const output = enqueue(s, { channel: mainId, text: replyRequest, sourceId: anchor.id }, { desktopChat: true })
  const pending = s.jobForMessage(output.id)!
  assert.equal(pending.mode, 'answer')
  assert.equal(pending.watchRequest, true)
  assert.equal(pending.allowChatTools, undefined)
  assert.equal(pending.task, undefined)
  worker.kick()
  await idle(s)
  const receipt = s.need('messages', output.id)
  assert.equal(receipt.status, 'done', receipt.error)
  assert.deepEqual(receipt.link, { type: 'tasks', tab: 'Scheduled' })
  const [w] = watches(s)
  assert.ok(w)
  const current = w.createdAt + 6 * minute
  const incoming = mail({ date: new Date(current - minute).toISOString() })
  kit.thread.items.push(incoming)
  observeWatches(s, [incoming], current)
  worker.tick(current)
  assert.ok(worker.active.has('model-preview'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(worker.active.size, 0)
  assert.equal(watches(s)[0].status, 'completed')
  assert.equal(delivered(s).length, 1)
  worker.tick(current + 1)
  assert.equal(worker.active.size, 0)
  assert.equal(calls.length, 2)
  assert.deepEqual(s.all('approvals'), [])
  assert.deepEqual(s.all('routines'), before)
  assert.deepEqual(s.all('tasks'), tasks)
})

async function watchedDraft(t: TestContext) {
  const g = gmailFixture(t)
  const { store: s, kit, state, sourceId, calls } = g
  const at = Number(received) + 1000
  s.meta('preferences', { ...s.settings, timezone: 'UTC', quietStart: '00:00', quietEnd: '00:00' })
  const created = await turn(s, kit, ask(s, replyRequest, { sourceId }), model(intent), at)
  assert.equal(created.sources?.[0].id, sourceId, created.text)
  const latest = threadRow('answer', 5000)
  state.rows.push(latest)
  state.otherMessages.set(state.original.id, state.original)
  state.original = { ...latest, raw: rawMessage() }
  await checkWatches(
    s,
    kit,
    model({ quote: 'Short & clear', text: 'Thanks for the update. Could you clarify the options?' }),
    signal,
    at + 16 * minute,
  )
  const [m] = delivered(s)
  assert.ok(m.watchDraft)
  assert.equal(s.all('approvals').length, 0)
  assert.ok(calls.every((c) => c.url.searchParams.get('format') === 'metadata'))
  const request = (extra = {}, cancel = signal) =>
    reviewWatchDraft(s, kit, m.id, { updatedAt: m.updatedAt, ...extra }, cancel)
  return { ...g, m, request }
}

test('a desktop watch draft can open one signed review of the exact verified Gmail reply', async (t) => {
  const { store: s, request, m, sends, signed, calls } = await watchedDraft(t)
  const before = calls.length
  await assert.rejects(request({ body: 'Injected', to: ['wrong@example.org'] }), /Unrecognized/)
  await assert.rejects(request({ updatedAt: m.updatedAt - 1 }), /changed/)
  assert.equal(calls.length, before)
  const results = await Promise.allSettled([request(), request()])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const updated = s.need('messages', m.id)
  assert.equal(updated.watchDraft, undefined)
  assert.ok(updated.approval)
  const review = s.need('approvals', updated.approval)
  assert.equal(review.state, 'pending')
  assert.ok(review.action.type === 'send_email')
  assert.equal(review.action.body, m.watchDraft)
  assert.equal(review.action.reply?.sourceId, signed('answer'))
  assert.deepEqual(review.action.to, [sender])
  assert.deepEqual(s.proposal(review.id).action, review.action)
  await assert.rejects(request({ updatedAt: updated.updatedAt }), /changed/)
  assert.equal(s.all('approvals').length, 1)
  assert.deepEqual(sends, [])
})

for (const edge of [
  'newer',
  'simultaneous',
  'incomplete',
  'sender',
  'edited',
  'deleted',
  'revoked',
  'stopped',
  'existing',
]) {
  test('a watched draft stays local if verification fails · ' + edge, async (t) => {
    const { store: s, request, m, state, sends, kit, calls, signed } = await watchedDraft(t)
    const cancel = new AbortController()
    if (edge === 'newer') state.rows.push(threadRow('other', 7000))
    if (edge === 'simultaneous') state.rows.push(threadRow('other', 5000))
    if (edge === 'incomplete') kit.watchThread = async () => ({ items: [], errors: [], truncated: true })
    if (edge === 'sender')
      state.original.raw = rawMessage(
        headers.map((h) => (h.startsWith('From:') ? 'From: Someone <different@example.org>' : h)),
      )
    if (edge === 'edited')
      state.beforeThread = () => {
        s.patch('messages', m.id, { text: 'different' })
      }
    if (edge === 'deleted')
      state.beforeThread = () => {
        s.remove('messages', m.quote!)
      }
    if (edge === 'revoked')
      state.beforeThread = () => {
        kit.list = () => []
      }
    if (edge === 'stopped')
      state.beforeThread = () => {
        cancel.abort()
      }
    if (edge === 'existing') {
      const item = await kit.detail(signed('answer'))
      const { prepare } = await import('../server/reviews.ts')
      const { planMail } = await import('../server/mail-review.ts')
      prepare(
        s,
        kit,
        mainId,
        undefined,
        planMail(
          job(s, 'Draft a reply to this email.', 'action', { sourceId: item.id }),
          { body: 'Another draft.' },
          kit.list(),
          [item],
        ),
      )
    }
    const count = s.all('approvals').length
    await assert.rejects(request({}, cancel.signal))
    assert.equal(s.all('approvals').length, count)
    assert.equal(s.need('messages', m.id).approval, undefined)
    if (!['sender', 'existing'].includes(edge))
      assert.ok(calls.every((c) => c.url.searchParams.get('format') === 'metadata'))
    assert.deepEqual(sends, [])
  })
}

test('a verified Gmail send receipt follows one signed conversation using GET metadata only', async (t) => {
  const { store: s, kit, state, account, original, calls, sends, sourceId, signed } = gmailFixture(t)
  const at = Number(received) + 1000
  s.meta('preferences', { ...s.settings, timezone: 'UTC', quietStart: '00:00', quietEnd: '00:00' })
  const confirmation = 'Accepted by Gmail.'
  const review = s.put('approvals', {
    ...entity('review', at),
    channel: mainId,
    state: 'approved',
    preview: untrusted,
    title: 'Gmail review',
    action: { type: 'send_email', to: [sender], connectorId: account.id, subject: 'Subject', body: untrusted },
    result: { message: confirmation, id: original.id },
  })
  const reviewed = s.addMessage({ channel: mainId, role: 'assistant', text: 'Review', approval: review.id })
  const invalid = await turn(s, kit, ask(s, replyRequest, { quote: reviewed.id }), model(intent), at)
  assert.match(invalid.text, /didn’t start/)
  assert.deepEqual(watches(s), [])
  assert.equal(calls.length, 1)
  state.original.labelIds = ['SENT']
  state.rows = [
    {
      ...original,
      labelIds: ['SENT'],
      payload: {
        headers: [
          { name: 'From', value: account.name },
          { name: 'To', value: sender },
          { name: 'Subject', value: 'Private subject' },
        ],
      },
    },
  ]
  s.addMessage({ ...entity('confirmation', at), channel: mainId, role: 'assistant', text: confirmation })
  const created = await turn(s, kit, ask(s, replyRequest), model(intent), at)
  assert.equal(created.sources?.[0].id, sourceId, created.text)
  const [w] = watches(s)
  assert.ok(w.baseline.kind === 'gmail' && w.baseline.requireSent)
  state.rows.push(threadRow('answer', 5000))
  observeWatches(s, (await kit.watchThread(sourceId, signal)).items, at + minute)
  await checkWatches(
    s,
    kit,
    model({ quote: 'Short & clear', text: 'Thanks for making that clear. I appreciate the update.' }),
    signal,
    at + minute,
  )
  const [notification] = delivered(s)
  assert.equal(notification.sources?.[0].id, signed('answer'))
  assert.match(notification.text, /Draft for review/)
  assert.equal(s.all('approvals').length, 1)
  assert.deepEqual(sends, [])
  assert.ok(calls.every((call) => call.method === 'GET' && call.url.searchParams.get('format') === 'metadata'))
  assert.doesNotMatch(
    JSON.stringify([watches(s), listWatches(s, kit), notification]),
    /Private subject|secret-personal|Short & clear|@example/,
  )
})

test('declined, moved, altered or non-SENT receipts cannot be reinterpreted as permission', async (t) => {
  for (const mode of ['wrong channel', 'pending', 'missing receipt', 'not sent', 'removed', 'lost sent']) {
    const { s, kit } = fixture(t)
    const a = s.put('approvals', {
      ...entity(),
      channel: mode === 'wrong channel' ? addChannel(s).id : mainId,
      state: mode === 'pending' ? 'pending' : 'approved',
      title: 'Mail',
      preview: untrusted,
      action: { type: 'send_email', to: [supplier], connectorId: google.id, subject: 'Samples', body: untrusted },
      result: mode === 'missing receipt' ? undefined : { message: 'Accepted.', id: 'approved-id' },
    })
    const m = s.addMessage({ channel: mainId, role: 'assistant', text: 'Review.', approval: a.id })
    if (mode === 'not sent') kit.thread.items = [{ ...anchor, sentByMe: false }]
    const finish = await watchTurn(s, kit, ask(s, replyRequest, { quote: m.id }), model(intent), signal, now)
    if (mode === 'removed') s.remove('approvals', a.id)
    assert.ok(finish)
    s.atomic(finish)
    if (mode === 'lost sent') {
      assert.equal(watches(s).length, 1)
      kit.thread.items = [{ ...anchor, sentByMe: false }, mail()]
      await checkWatches(s, kit, model(proposal), signal, later)
      assert.equal(watches(s)[0].diagnostic, 'incomplete')
      assert.deepEqual(delivered(s), [])
    } else assert.deepEqual(watches(s), [], mode)
    if (['wrong channel', 'pending', 'missing receipt'].includes(mode)) assert.equal(kit.reads.length, 0)
    assert.ok(kit.reads.every((read) => read.type === 'thread' && read.background))
  }
})

test('an observed reply missing from a fresh read blocks a false silence or late alert', async (t) => {
  const f = fixture(t)
  const { s, kit, calls } = f
  await start(f, silenceRequest, silence)
  const before = watches(s)[0]
  const late = mail({ id: 'late', date: new Date(friday + minute).toISOString() })
  const onTime = mail({ date: new Date(friday - minute).toISOString() })
  const at = friday + 2 * minute
  observeWatches(
    s,
    [mail({ from: undefined }), mail({ from: 'broken' }), mail({ date: new Date(at + 1).toISOString() })],
    at,
  )
  assert.deepEqual(watches(s), [before])
  observeWatches(s, [late, onTime], at)
  const seen = watches(s)[0]
  assert.equal(seen.pendingReplyAt, friday - minute)
  observeWatches(s, [late, onTime], at)
  assert.deepEqual(watches(s), [seen])
  for (const rows of [[anchor], [anchor, late]]) {
    kit.thread.items = rows
    await checkWatches(s, kit, model({}, calls), signal, Math.max(at, watches(s)[0].nextCheck))
    const [w] = watches(s)
    assert.equal(w.diagnostic, 'incomplete')
    assert.ok(w.nextCheck > at)
    assert.deepEqual(delivered(s), [])
  }
  kit.thread.items = [anchor, late, onTime]
  await checkWatches(s, kit, model({}, calls), signal, watches(s)[0].nextCheck)
  assert.equal(watches(s)[0].diagnostic, 'answered')
  assert.equal(calls.length, 1)
  assert.deepEqual(delivered(s), [])
})

test('a reply delivered while the request waits for inference stays outside its baseline', async (t) => {
  const { s, kit, calls } = fixture(t)
  const j = { ...ask(s, replyRequest, { sourceId: anchor.id }), createdAt: now }
  const incoming = mail()
  const stream: Stream = async function* () {
    kit.thread.items.push(incoming)
    yield JSON.stringify(intent)
  }
  const finish = await watchTurn(s, kit, j, stream, signal)
  assert.ok(finish)
  s.atomic(finish)
  const [w] = watches(s)
  assert.equal(w.createdAt, now)
  assert.equal(w.diagnostic, 'observed')
  assert.ok(w.baseline.kind === 'gmail' && w.baseline.messages.length === 1)
  assert.equal(hasDueWatches(s, now + minute), true)
  await checkWatches(s, kit, model(proposal, calls), signal, now + minute)
  assert.equal(delivered(s)[0].sources?.[0].id, incoming.id)
  assert.equal(calls.length, 1)
})

test('a missing or conflicting named target cannot control a different watch, even when only one is open', async (t) => {
  const f = fixture(t)
  const { s, kit } = f
  const { j } = await start(f)
  const [w] = watches(s)
  const code = w.id.slice(0, 8)
  for (const text of [
    'Cancel my Dana watch',
    'Cancel my watch for Dana',
    'Cancel watch ' + code + ' and 01234567',
    'Cancel or pause the watch',
    'Cancel my Dana watch ' + code,
  ]) {
    await turn(s, kit, ask(s, text), manage('cancel', 'Cancel'))
    assert.deepEqual(watches(s), [w], text)
  }
  await turn(s, kit, ask(s, 'Pause that watch', { quote: j.input }), manage('pause', 'Pause'))
  assert.equal(watches(s)[0].status, 'paused')
  await turn(s, kit, ask(s, 'Resume watch ' + code), manage('resume', 'Resume'))
  assert.equal(watches(s)[0].status, 'watching')
  await turn(s, kit, ask(s, 'Cancel my supplier watch'), manage('cancel', 'Cancel', 'supplier'))
  assert.equal(watches(s)[0].status, 'cancelled')
})

test('archiving a parent group suspends reads, observations, controls and creation in its channels', async (t) => {
  const f = fixture(t)
  const { s, kit } = f
  const parent = addChannel(s, 'group')
  const channel = addChannel(s).id
  s.patch('channels', channel, { parent: parent.id })
  await start(f, replyRequest, intent, { channel, sourceId: anchor.id })
  const [initial] = watches(s)
  s.patch('channels', parent.id, { archived: true })
  assert.deepEqual(listWatches(s, kit), [])
  observeWatches(s, [mail()], later)
  assert.equal(hasDueWatches(s, later), false)
  await checkWatches(s, kit, model(proposal), signal, later)
  await turn(s, kit, ask(s, silenceRequest, { channel, sourceId: anchor.id }), model(silence))
  assert.throws(
    () => changeWatch(s, kit, initial.id, { action: 'cancel', revision: initial.revision }),
    /no longer available/,
  )
  assert.deepEqual(watches(s), [initial])
  assert.equal(kit.reads.length, 1)
  s.patch('channels', parent.id, { archived: false })
  assert.equal(hasDueWatches(s, later), true)
})

test('Tasks loads grants once and lists closed watches by completion time', async (t) => {
  const f = fixture(t)
  const { s, kit } = f
  await start(f)
  await start(f, changeRequest, summary, { sourceId: pr.id })
  const [newer, older] = watches(s)
  changeWatch(s, kit, newer.id, { action: 'cancel', revision: newer.revision }, now + minute)
  changeWatch(s, kit, older.id, { action: 'cancel', revision: older.revision }, now + 2 * minute)
  let scans = 0
  const views = listWatches(s, {
    list() {
      scans++
      return kit.connectors
    },
  })
  assert.equal(scans, 1)
  assert.deepEqual(
    views.map((w) => w.id),
    [older.id, newer.id],
  )
})
