import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { Connector, SourceItem } from '../shared/connectors.ts'
import { Connectors } from '../server/connectors/index.ts'
import { ConnectionStore } from '../server/connectors/storage.ts'
import { DAY } from '../server/connectors/time.ts'
import { mailCoverage, type MailCoverage } from '../server/proactive/coverage.ts'
import { candidates, pendingPreparation, reconcile } from '../server/proactive/state.ts'
import { job, workspace } from './harness.ts'

const now = Date.parse('2026-12-16T22:00:00Z')
const signal = new AbortController().signal
const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me/messages'
const graph = 'https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages'
const message = (id: number, labels = ['INBOX'], date = now - 60_000) => ({
  id: 'privateId' + id,
  threadId: 'thread' + id,
  labelIds: labels,
  internalDate: String(date),
  snippet: 'Private order details ' + id,
  payload: { headers: [{ name: 'Subject', value: 'Nightjar ' + id }] },
})

/** Synthetic, unexpired grants in a disposable workspace. All network calls
 * are intercepted here, including unexpected URLs and refresh requests. */
function provider(t: TestContext, google = 0, outlook = 0, briefs = true) {
  const s = workspace(t)
  let kit = new Connectors(s.db, s.dir)
  const j = job(s, 'check', 'checkin')
  const connections = new ConnectionStore(s.db, s.dir)
  const cfg = {
    sources: ['mail'],
    actions: [],
    createdAt: new Date(now).toISOString(),
  } satisfies Partial<Connector>
  const secret = { accessToken: 'fixture', refreshToken: 'privateToken', sub: 'test', expires: Date.now() + DAY }
  if (google)
    connections.insert(
      { ...cfg, kind: 'google', id: 'google-id', name: 'test@example.org', google: { services: ['gmail'] } },
      { ...secret, kind: 'google' },
    )
  if (outlook) {
    const clientId = '4513c950-a0df-4ace-9c4b-3b75a0529d92'
    const prev = process.env.OPENDAWN_MICROSOFT_CLIENT_ID
    process.env.OPENDAWN_MICROSOFT_CLIENT_ID = clientId
    t.after(() => {
      if (prev === undefined) delete process.env.OPENDAWN_MICROSOFT_CLIENT_ID
      else process.env.OPENDAWN_MICROSOFT_CLIENT_ID = prev
    })
    connections.insert(
      { ...cfg, kind: 'microsoft', id: 'ms-id', name: 'Outlook', work: { target: 'work@example.org', briefs } },
      { ...secret, kind: 'microsoft', clientId, tenant: process.env.OPENDAWN_MICROSOFT_TENANT || 'common' },
    )
  }
  const messages = Array.from({ length: google }, (_, n) => message(n))
  const inbox = Array.from({ length: outlook }, (_, n) => ({
    id: 'outlookPrivateId' + n,
    subject: 'Jacaranda ' + n,
    receivedDateTime: new Date(now - 60_000).toISOString(),
    bodyPreview: 'Private details',
  }))
  const calls: URL[] = []
  const errors: unknown[] = []
  const behavior = {
    failCursor: false,
    gmailNext: undefined as unknown,
    outlookNext: undefined as unknown,
    mismatchedId: false,
    beforeMetadata: undefined as (() => void) | undefined,
  }
  t.mock.method(globalThis, 'fetch', async (input: URL | string, init: RequestInit) => {
    const url = new URL(input)
    calls.push(url)
    const params = url.searchParams
    const path = url.origin + url.pathname
    try {
      assert.equal(init.method || 'GET', 'GET')
      assert.equal(init.redirect, 'error')
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture')
      assert.ok(!init.body)
      if (path === gmail) {
        const size = Number(params.get('maxResults'))
        const query = params.get('q')!
        assert.match(query, /^(?:in:inbox|\{in:inbox in:sent\}) after:\d+ before:\d+$/)
        const before = Number(query.split('before:')[1]) * 1000
        const rows = messages.filter((m) => Number(m.internalDate) < before)
        const cursor = params.get('pageToken')
        if (cursor && behavior.failCursor) return new Response('private rejection', { status: 400 })
        if (cursor) assert.match(cursor, /^p_\d+$/)
        const start = cursor ? Number(cursor.slice(2)) : 0
        return Response.json({
          messages: rows.slice(start, start + size).map(({ id }) => ({ id })),
          nextPageToken: behavior.gmailNext ?? (start + size < rows.length ? 'p_' + (start + size) : undefined),
        })
      }
      if (path === graph) {
        assert.equal(params.get('$orderby'), 'receivedDateTime desc')
        assert.match(params.get('$filter') || '', /^receivedDateTime ge .* and receivedDateTime lt /)
        assert.ok(!params.get('$select')!.split(',').includes('body'))
        assert.ok(!params.has('injected'))
        const size = Number(params.get('$top'))
        const start = Number(params.get('$skip') || 0)
        const next = graph + '?%24skip=' + (start + size) + '&injected=private-link-content'
        return Response.json({
          value: inbox.slice(start, start + size),
          '@odata.nextLink': behavior.outlookNext ?? (start + size < inbox.length ? next : undefined),
        })
      }
      assert.ok(path.startsWith(gmail + '/'))
      assert.equal(params.get('format'), 'metadata')
      const row = messages.find((m) => path === gmail + '/' + m.id)
      assert.ok(row)
      if (params.has('fields')) {
        assert.equal(params.get('fields'), 'id,internalDate,labelIds')
        assert.ok(!params.has('metadataHeaders'))
        return Response.json({ id: row.id, internalDate: row.internalDate, labelIds: row.labelIds })
      }
      assert.deepEqual(params.getAll('metadataHeaders'), ['From', 'To', 'Subject'])
      behavior.beforeMetadata?.()
      return Response.json(behavior.mismatchedId ? { ...row, id: 'different' } : row)
    } catch (error) {
      errors.push(error)
      throw error
    }
  })
  t.after(() => {
    if (errors.length) throw errors[0]
  })
  const read = (at = now, sent = false) => mailCoverage(s, kit, j, signal, sent, at)
  function publish(result: MailCoverage, rows: SourceItem[] = candidates(s, j, result.items, now)) {
    return s.atomic(() => {
      reconcile(s, j, result.items, rows, [], now, new Set())
      return result.commit(rows)
    })
  }
  return {
    s,
    j,
    kit,
    calls,
    messages,
    read,
    publish,
    behavior,
    reopen: () => {
      kit = new Connectors(s.db, s.dir)
    },
  }
}

test('Gmail and Outlook page beyond provider caps independently and poll new arrivals during catch-up', async (t) => {
  const { s, calls, messages, read, publish, reopen } = provider(t, 58, 103)
  const seen = new Set<string>()
  const frozen = new Set<string>()
  for (let pass = 0; pass < 20; pass++) {
    if (pass === 1) {
      reopen()
      messages.unshift(message(500, ['INBOX'], now + 20_000))
    }
    const start = calls.length
    const result = await read(now + pass * 60_000)
    assert.deepEqual(result.errors, [])
    assert.ok(result.items.length <= 20)
    if (!pass) assert.equal(result.items.length, 16)
    if (pass === 1) assert.ok(result.items.some((i) => i.title === 'Nightjar 500'))
    for (const i of result.items) seen.add(i.title)
    const current = calls.slice(start)
    assert.ok(current.filter((u) => u.searchParams.has('format')).length <= 10)
    assert.ok(current.filter((u) => u.searchParams.has('$top')).length <= 2)
    for (const url of current) if (url.searchParams.has('pageToken')) frozen.add(url.searchParams.get('q')!)
    assert.equal(publish(result), !result.truncated)
    assert.doesNotMatch(
      JSON.stringify(s.getMeta('mailCoverage', {})),
      /Nightjar|private|test@|example|gmail|outlook|Jacaranda|google-id|ms-id|https|select|injected/i,
    )
    if (!result.truncated) break
    assert.ok(pass < 19)
  }
  assert.equal(frozen.size, 1)
  assert.equal(seen.size, 162)
  assert.ok(calls.some((u) => Number(u.searchParams.get('$skip')) > 80))
  assert.ok(calls.some((u) => u.searchParams.get('pageToken') === 'p_48'))
  const start = calls.length
  const quiet = await read(now + 3_600_000)
  assert.equal(quiet.truncated, false)
  assert.equal(calls.slice(start).filter((u) => u.searchParams.has('format')).length, 1)
})

test('empty and excluded pages advance, while watches and disabled sent access remain Inbox-only', async (t) => {
  const { s, j, kit, messages, calls, read, publish } = provider(t, 19)
  for (const m of messages.slice(0, 16)) m.labelIds = ['INBOX', 'CATEGORY_PROMOTIONS']
  messages[0].labelIds = ['SENT']
  messages[1].labelIds = ['INBOX', 'TRASH']
  messages[2].labelIds = ['INBOX', 'DRAFT']
  messages[3].labelIds = ['INBOX', 'SPAM']
  messages[4].labelIds = []
  const first = await read(now, true)
  assert.ok(first.truncated)
  assert.ok(first.items.every((i) => i.promotion && !i.sentByMe))
  assert.deepEqual(candidates(s, j, first.items, now), [])
  assert.equal(publish(first), false)
  const second = await read()
  assert.deepEqual(second.items.map((i) => i.title).sort(), ['Nightjar 16', 'Nightjar 17', 'Nightjar 18'])
  assert.ok(publish(second))
  s.meta('preferences', { ...s.settings, sentMailBriefs: true })
  const watch = { ...job(s, 'watch', 'answer'), routine: 'monitor' }
  const watched = await mailCoverage(s, kit, watch, signal, true, now)
  assert.ok(!watched.items.some((i) => i.sentByMe))
  assert.ok(calls.every((u) => !u.searchParams.get('q')?.includes('in:sent')))
  const withSent = await read(now, true)
  assert.ok(withSent.items.some((i) => i.sentByMe))
  publish(withSent)
  const pending = await read(now, true)
  s.meta('preferences', { ...s.settings, sentMailBriefs: false })
  assert.equal(pending.commit(pending.items), false)
  const saved = JSON.stringify(s.getMeta('mailCoverage', {}))
  assert.doesNotMatch(saved, /"sent":true/)
  const start = calls.length
  await assert.rejects(mailCoverage(s, kit, { ...j, model: { provider: 'codex', model: '' } }, signal, true))
  assert.equal(calls.length, start)
})

test('a failed token resets just that account even without publication, and never leaks provider text', async (t) => {
  const { behavior, calls, read, publish } = provider(t, 36, 39)
  publish(await read())
  behavior.failCursor = true
  const partial = await read()
  assert.ok(partial.truncated)
  assert.equal(partial.errors.length, 1)
  assert.doesNotMatch(JSON.stringify(partial.errors), /private|p_8/)
  assert.ok(partial.items.some((i) => i.connectorId === 'ms-id'))
  behavior.failCursor = false
  const before = calls.length
  const recovered = await read()
  const current = calls.slice(before)
  assert.deepEqual(recovered.errors, [])
  assert.ok(current.every((u) => !u.searchParams.has('pageToken')))
  assert.ok(current.some((u) => u.searchParams.get('$skip') === '8'))
  publish(recovered)
  behavior.mismatchedId = true
  const spoofed = await read()
  assert.ok(spoofed.errors.length)
  assert.ok(!spoofed.items.some((i) => i.connectorId === 'google-id'))
  assert.equal(publish(spoofed), false)
})

test('a cycle through distinct provider tokens is rejected and retried from a clean first page', async (t) => {
  const { behavior, read, publish, calls } = provider(t, 65)
  publish(await read())
  publish(await read())
  behavior.gmailNext = 'p_16'
  const cycle = await read()
  assert.ok(cycle.truncated)
  assert.match(cycle.errors[0].message, /repeated page/)
  behavior.gmailNext = undefined
  const start = calls.length
  assert.deepEqual((await read()).errors, [])
  assert.ok(calls.slice(start).every((url) => !url.searchParams.has('pageToken')))
})

test('a new row below an unchanged first message is found even when receipt timestamps tie', async (t) => {
  const { s, j, read, publish, messages } = provider(t, 9)
  assert.ok(publish(await read()))
  messages.splice(7, 0, message(70))
  const shifted = await read()
  assert.equal(candidates(s, j, shifted.items, now)[0].title, 'Nightjar 70')
  assert.ok(publish(shifted))
  assert.equal((await read()).items.length, 1)
})

test('alternating Inbox watches and sent-enabled checks each reach all eight accounts', async (t) => {
  const { s, j, kit, publish, calls } = provider(t, 1)
  const records = new ConnectionStore(s.db, s.dir)
  const [first] = kit.list()
  const secret = records.secret(first, 'google')
  for (let n = 1; n < 8; n++)
    records.insert({ ...first, id: 'account-' + n, name: 'address' + n + '@example.org' }, secret)
  s.meta('preferences', { ...s.settings, sentMailBriefs: true })
  const watch = { ...j, mode: 'answer' as const, routine: 'monitor' }
  const watched = new Set<string>()
  const checked = new Set<string>()
  for (let pass = 0; pass < 2; pass++) {
    for (const run of [watch, j]) {
      const start = calls.length
      const result = await mailCoverage(s, kit, run, signal, true, now)
      assert.deepEqual(result.errors, [])
      assert.equal(result.items.length, 4)
      const queries = calls.slice(start).filter((url) => url.searchParams.has('q'))
      assert.equal(queries.length, 4)
      assert.ok(queries.every((url) => url.searchParams.get('q')!.includes('in:sent') === (run === j)))
      for (const item of result.items) (run === watch ? watched : checked).add(item.connectorId)
      assert.equal(publish(result), false)
    }
  }
  assert.equal(watched.size, 8)
  assert.deepEqual(checked, watched)
})

test('a pass lasting several days finishes before the next periodic rescan starts', async (t) => {
  const { read, publish } = provider(t, 49)
  for (let day = 0; day <= 3; day++) {
    const pass = await read(now + day * DAY)
    assert.equal(publish(pass), day === 3)
  }
  const quiet = await read(now + 3 * DAY + 60_000)
  assert.equal(quiet.items.length, 1)
  assert.ok(publish(quiet))
  assert.ok((await read(now + 4 * DAY)).truncated)
})

test('provider page inputs reject URLs, unsafe Graph offsets, repeated tokens and foreground requests', async (t) => {
  const { kit, calls, behavior, read, publish } = provider(t, 43, 43)
  for (const link of [
    'https://other.invalid/v1.0/me/mailFolders/inbox/messages?$skip=20',
    graph.replace('inbox', 'sentitems') + '?$skip=9',
    graph + '?$skip=0',
    graph + '?$skip=18&$skip=24',
    graph + '?$skip=5%26injected=secret',
    graph + '?$skiptoken=arbitrary',
  ]) {
    behavior.outlookNext = link
    behavior.gmailNext = 'https://other.invalid/private'
    const invalid = await read()
    assert.equal(invalid.errors.length, 2)
    assert.equal(publish(invalid), false)
    assert.doesNotMatch(JSON.stringify(invalid), /other.invalid|injected|sentitems/)
  }
  behavior.outlookNext = undefined
  behavior.gmailNext = undefined
  publish(await read())
  behavior.gmailNext = 'p_8'
  assert.match((await read()).errors[0].message, /invalid mail cursor/)
  const before = calls.length
  assert.throws(() => kit.recent({ kind: 'mail', connectorId: 'google-id', mailPage: { keep: 1 } }), /Invalid/)
  assert.throws(() => kit.search('query', { kind: 'mail', background: true, mailPage: { keep: 1 } }), /Invalid/)
  assert.equal(calls.length, before)
})

test('Outlook never reads without background access and a changed grant invalidates the pending page', async (t) => {
  const { kit, s, calls, read, publish } = provider(t, 0, 60, false)
  const none = await read()
  assert.deepEqual(none.items, [])
  assert.equal(calls.length, 0)
  kit.workBriefs('ms-id', true)
  publish(await read())
  const pending = await read()
  assert.ok(calls.some((u) => u.searchParams.has('$skip')))
  kit.workBriefs('ms-id', false)
  assert.equal(pending.commit(pending.items), false)
  assert.deepEqual(s.getMeta('mailCoverage', {}), { positions: {}, turns: {} })
  kit.workBriefs('ms-id', true)
  const start = calls.length
  await read()
  assert.ok(calls.slice(start).every((u) => !u.searchParams.has('$skip')))
})

test('revoking sent access during a metadata request discards the entire affected account', async (t) => {
  const { s, messages, read, behavior, calls } = provider(t, 20)
  messages[0].labelIds = ['SENT']
  s.meta('preferences', { ...s.settings, sentMailBriefs: true })
  behavior.beforeMetadata = () => {
    behavior.beforeMetadata = undefined
    s.meta('preferences', { ...s.settings, sentMailBriefs: false })
  }
  const pass = await read(now, true)
  assert.deepEqual(pass.items, [])
  assert.ok(calls.filter((u) => u.searchParams.has('format')).length <= 4, 'cancel queued metadata')
  assert.equal(pass.commit([]), false)
  assert.deepEqual(s.getMeta('mailCoverage', {}), {})
})

test('a scheduled check can recheck a watch suggestion from a different page without reading Gmail bodies', async (t) => {
  const { s, j, kit, read, calls, messages } = provider(t, 61)
  s.meta('preferences', { ...s.settings, prepare: true })
  const watch = { ...j, mode: 'answer' as const, scheduled: true, routine: 'watch' }
  const first = await mailCoverage(s, kit, watch, signal, false, now)
  const source = first.items.find((i) => i.title === 'Nightjar 8')!
  const actions = [
    {
      items: [source],
      kind: 'decision' as const,
      title: 'Choose Nightjar order',
      quote: source.snippet,
      important: false,
    },
  ]
  s.atomic(() => {
    reconcile(s, watch, first.items, first.items, actions, now, new Set())
    first.commit(first.items)
  })
  const findings = s.all('tasks').filter((task) => task.finding)
  assert.equal(findings.length, 1)
  assert.ok(findings[0].finding?.prepareOnCheck)
  await read()
  assert.ok(!calls.some((u) => u.searchParams.has('fields')), 'a manual check does not refresh old suggestions')
  j.routine = 'checkin'
  j.scheduled = true
  const next = await read()
  assert.ok(next.items.length <= 20)
  assert.deepEqual(next.errors, [])
  assert.deepEqual(
    pendingPreparation(s, j, next.items, new Set()).map((row) => row.item),
    [source],
  )
  assert.equal(calls.filter((u) => u.searchParams.has('fields')).length, 1)
  assert.ok(!calls.some((u) => u.searchParams.get('format') === 'raw'))
  assert.ok(!JSON.stringify(s.getMeta('mailCoverage', {})).includes(source.id))
  messages[8].labelIds = ['SENT']
  const before = calls.length
  const gone = await read()
  assert.ok(!gone.items.some((i) => i.id === source.id))
  assert.deepEqual(pendingPreparation(s, j, gone.items, new Set()), [])
  const target = calls.slice(before).filter((u) => u.pathname.endsWith('/privateId8'))
  assert.equal(target.length, 1)
  assert.equal(target[0].searchParams.get('fields'), 'id,internalDate,labelIds')
  messages[8].labelIds = ['INBOX']
  messages[8].snippet = 'This is a different message revision'
  assert.ok(!(await read()).items.some((i) => i.id === source.id))
  const count = calls.filter((u) => u.searchParams.has('fields')).length
  s.meta('preferences', { ...s.settings, prepare: false })
  await read()
  assert.equal(calls.filter((u) => u.searchParams.has('fields')).length, count)
})

test('Gmail can use the entire allowance with an empty local inbox, including after a restart', async (t) => {
  const { s, j, kit, read, publish, calls, reopen, messages } = provider(t, 45)
  kit.connectInbox()
  const checked = new Set<string>()
  for (let pass = 0; pass < 3; pass++) {
    if (pass === 1) {
      reopen()
      for (let n = 1; n <= 3; n++) messages.unshift(message(100 + n, ['INBOX'], now + n * 1000))
    }
    const start = calls.length
    const scan = await read(now + pass * 60_000)
    assert.deepEqual(scan.errors, [])
    const rows = candidates(s, j, scan.items, now)
    for (const row of rows) checked.add(row.id)
    if (pass === 1) assert.equal(rows.filter((r) => Date.parse(r.date) > now).length, 3)
    assert.ok(scan.items.length <= 20)
    assert.equal(calls.slice(start).filter((u) => u.pathname.endsWith('/messages')).length, pass ? 2 : 1)
    assert.equal(publish(scan), pass === 2)
    assert.equal(checked.size, [16, 35, 48][pass])
  }
  assert.deepEqual(candidates(s, j, (await read(now + 300_000)).items, now), [])
})

test('a newer thread observation prevents an older page reviving work across a restart', async (t) => {
  const { s, j, read, publish, messages, reopen } = provider(t, 19)
  messages[7] = message(7, ['INBOX'], now - 5000)
  messages[7].snippet = 'All settled, no action is required.'
  messages[17].threadId = messages[7].threadId
  messages[17].snippet = 'Please approve the invoice.'
  assert.equal(publish(await read()), false)
  reopen()
  const old = await read(now + 1000)
  assert.equal(
    old.items.some((i) => i.threadId === messages[7].threadId),
    false,
  )
  assert.equal(
    old.items.some((i) => i.title === 'Nightjar 18'),
    true,
  )
  assert.equal(publish(old), true)
  assert.doesNotMatch(
    JSON.stringify(s.getMeta('mailCoverage', {})),
    /settled|invoice|Nightjar|thread7|private|google-id/,
  )
  messages.unshift({ ...message(88, ['INBOX'], now + 10_000), threadId: messages[7].threadId })
  const later = await read(now + 20_000)
  assert.equal(candidates(s, j, later.items, now)[0].title, 'Nightjar 88')
})

test('a continuation reads only outstanding frozen cursors and cannot advance past an uncommitted page', async (t) => {
  const { s, j, kit, calls, read, publish } = provider(t, 37, 2)
  kit.connectInbox()
  const first = await read()
  const start = calls.length
  const more = await first.more!(signal)
  assert.ok(more.items.length)
  assert.ok(more.items.every((i) => i.connectorId === 'google-id'))
  assert.ok(
    calls
      .slice(start)
      .every((u) => u.searchParams.has('pageToken') || u.searchParams.get('format') === 'metadata'),
  )
  const third = await more.more!(signal)
  assert.equal(third.more, undefined)
  const rows = [...first.items, ...more.items, ...third.items]
  assert.equal(new Set(rows.map((i) => i.id)).size, 39)
  assert.equal(more.commit(rows), false)
  assert.equal(third.commit(rows), false)
  assert.equal((await read()).items.length, first.items.length)
  s.atomic(() => {
    reconcile(s, j, rows, rows, [], now, new Set())
    assert.equal(first.commit(rows, true), true)
    assert.equal(more.commit(rows, true), true)
    assert.equal(third.commit(rows), true)
  })
  assert.equal(publish(await read()), true)
  assert.doesNotMatch(JSON.stringify(s.getMeta('mailCoverage', {})), /Nightjar|private|Jacaranda|google-id/)
})
