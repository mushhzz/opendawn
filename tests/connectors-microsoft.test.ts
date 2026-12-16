import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { listen } from '../server/app.ts'
import { ConnectionStore } from '../server/connectors/storage.ts'
import { sourcesFor, needsSources } from '../server/lookup.ts'
import { accessLabel, iconFor } from '../src/plugins/registry.ts'
import { appFixture, job } from './harness.ts'
import { microsoftFixture } from './microsoft-fixture.ts'
import type { MicrosoftAccess } from '../shared/connectors.ts'

const access: MicrosoftAccess = { services: ['mail', 'event'], briefs: false }
const zone = 'Australia/Melbourne'
const signal = new AbortController().signal

test('Microsoft requires a public client, valid tenant, explicit services and a trusted verification page', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = microsoftFixture(t)
  delete process.env.OPENDAWN_MICROSOFT_CLIENT_ID
  assert.equal(kit.options().microsoftConfigured, false)
  await assert.rejects(kit.beginMicrosoft(access), /valid Microsoft public client/)
  process.env.OPENDAWN_MICROSOFT_CLIENT_ID = provider.appId
  process.env.OPENDAWN_MICROSOFT_TENANT = '../foreign'
  await assert.rejects(kit.beginMicrosoft(access), /valid Microsoft public client/)
  process.env.OPENDAWN_MICROSOFT_TENANT = 'common'
  assert.equal(kit.options().microsoftConfigured, true)
  await assert.rejects(kit.beginMicrosoft({ services: [], briefs: true }), /Choose Outlook Mail/)
  assert.equal(provider.urls.length, 0)
  for (const bad of [
    'https://microsoft.com.evil.invalid/devicelogin',
    'http://microsoft.com/devicelogin',
    'https://microsoft.com/devicelogin?code=secret',
  ]) {
    provider.verification = bad
    await assert.rejects(kit.beginMicrosoft(access), /unsupported verification/)
  }
  assert.ok(provider.urls.every((url) => url.pathname.endsWith('/devicecode')))
})

test('polling respects server timing, slowdown and separate account confirmation before insertion', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = microsoftFixture(t)
  provider.pending.push('authorization_pending', 'slow_down')
  const start = await kit.beginMicrosoft(access)
  assert.equal(start.url, provider.verification)
  assert.equal(start.code, 'CODE-TEST')
  assert.match(start.handle, /^[a-zA-Z0-9_-]{43}$/)
  assert.doesNotMatch(JSON.stringify(start), /private-|Ignore provider/)
  assert.equal((await kit.pollMicrosoft(start.handle)).status, 'waiting')
  assert.equal(provider.urls.length, 1)
  assert.throws(() => kit.confirmMicrosoft(start.handle, provider.account), /Finish Microsoft sign-in/)
  provider.advance(start.wait)
  assert.deepEqual(await kit.pollMicrosoft(start.handle), { status: 'waiting', wait: 1000 })
  provider.advance(1000)
  assert.deepEqual(await kit.pollMicrosoft(start.handle), { status: 'waiting', wait: 6000 })
  const before = provider.urls.length
  provider.advance(2000)
  assert.equal((await kit.pollMicrosoft(start.handle)).status, 'waiting')
  assert.equal(provider.urls.length, before)
  provider.advance(4000)
  const result = await kit.pollMicrosoft(start.handle)
  assert.deepEqual(result, { status: 'ready', account: provider.account })
  assert.deepEqual(await kit.pollMicrosoft(start.handle), result)
  assert.equal(
    kit.list().some((c) => c.kind === 'microsoft'),
    false,
  )
  assert.throws(() => kit.confirmMicrosoft(start.handle, 'someone@example.org'), /confirm the displayed/)
  const connector = kit.confirmMicrosoft(start.handle, provider.account)
  assert.deepEqual(connector.sources, access.services)
  assert.deepEqual(connector.actions, [])
  assert.deepEqual(connector.work, { target: provider.account, briefs: false })
  assert.equal(iconFor(connector), 'microsoft')
  assert.match(accessLabel(connector), /On request/)
  assert.throws(() => kit.confirmMicrosoft(start.handle, provider.account), /expired or was cancelled/)
  await assert.rejects(provider.connect(kit), /already connected/)
  assert.deepEqual(provider.requested, [
    'User.Read Mail.Read Calendars.Read offline_access',
    'User.Read Mail.Read Calendars.Read offline_access',
  ])
  assert.ok(
    !provider.urls.some((url) => url.pathname.includes('calendar') || url.pathname.includes('mailFolders')),
  )
})

test('expired, refused, cancelled and reset attempts cannot save credentials or reopen sign-in', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const provider = microsoftFixture(t)
  const first = await kit.beginMicrosoft(access)
  kit.cancelMicrosoft(first.handle)
  await assert.rejects(kit.pollMicrosoft(first.handle), /expired or was cancelled/)
  const expired = await kit.beginMicrosoft(access)
  provider.advance(900_001)
  await assert.rejects(kit.pollMicrosoft(expired.handle), /expired or was cancelled/)
  provider.pending.push('authorization_declined')
  await assert.rejects(provider.connect(kit), /sign-in was declined/)
  const ready = await kit.beginMicrosoft(access)
  provider.advance(ready.wait)
  await kit.pollMicrosoft(ready.handle)
  store.atomic(() => kit.resetStorage())
  kit.finishReset()
  assert.throws(() => kit.confirmMicrosoft(ready.handle, provider.account), /expired or was cancelled/)
  const last = await kit.beginMicrosoft(access)
  kit.closeWork()
  await assert.rejects(kit.pollMicrosoft(last.handle), /expired or was cancelled/)
  await assert.rejects(kit.beginMicrosoft(access), /workspace is closing/)
  assert.ok(!kit.list().some((c) => c.kind === 'microsoft'))
})

test('Graph rejects missing, write and extra scopes and a mail-only grant never reads the calendar', async (t) => {
  const {
    worker: { kit },
    store,
    dir,
  } = await appFixture(t)
  const provider = microsoftFixture(t)
  for (const scope of [
    'Mail.Read',
    'User.Read',
    'User.Read Mail.Read Calendars.Read',
    'User.Read Mail.Read Mail.Send',
    'User.Read Mail.Read Files.Read',
  ]) {
    provider.granted = scope
    await assert.rejects(provider.connect(kit, ['mail']), /different permissions/)
  }
  assert.ok(!provider.urls.some((url) => url.origin === 'https://graph.microsoft.com'))
  provider.granted =
    'https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read profile openid email'
  const mail = await provider.connect(kit, ['mail'])
  assert.deepEqual(mail.sources, ['mail'])
  assert.equal(provider.requested.at(-1), 'User.Read Mail.Read offline_access')
  const item = (await kit.search('Jacaranda', { connectorId: mail.id })).items[0]
  assert.equal(item.kind, 'mail')
  const before = provider.urls.length
  assert.equal((await kit.recent({ kind: 'event', connectorId: mail.id })).items.length, 0)
  const forged = new ConnectionStore(store.db, dir).itemId({ ...item, kind: 'event', id: 'other' })
  await assert.rejects(kit.detail(forged), /no longer available/)
  assert.equal(provider.urls.length, before)
  kit.disconnect(mail.id)
  await assert.rejects(kit.detail(item.id), /no longer available/)
  provider.granted = undefined
  const calendar = await provider.connect(kit, ['event'])
  assert.deepEqual(calendar.sources, ['event'])
  assert.equal(provider.requested.at(-1), 'User.Read Calendars.Read offline_access')
  const result = await kit.search('Jacaranda', { connectorId: calendar.id })
  assert.deepEqual(
    result.items.map((i) => i.kind),
    ['event'],
  )
  await assert.rejects(kit.detail(item.id), /no longer available/)
})

test('bounded Outlook lists, exact item details, safe original links and local search stay read-only', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = microsoftFixture(t)
  const connected = await provider.connect(kit)
  const filter = { connectorId: connected.id, timeZone: zone }
  provider.next = true
  const rows = await kit.search('Jacaranda', filter)
  assert.deepEqual(rows.errors, [])
  assert.equal(rows.truncated, true)
  assert.deepEqual(
    rows.items.map((i) => i.kind),
    ['event', 'mail'],
  )
  const [event, mail] = rows.items
  assert.equal(event.location, 'Studio')
  assert.equal(event.from, 'organizer@example.org')
  assert.deepEqual(event.attendees, [provider.account])
  assert.match(event.start!, /Z$/)
  assert.match(event.url!, /^https:\/\/outlook.live.com\/calendar\//)
  assert.equal(mail.from, 'sender@example.org')
  assert.equal(mail.unread, true)
  assert.deepEqual(mail.to, [provider.account])
  assert.equal(mail.url, provider.mailLink)
  assert.equal(mail.body, undefined)
  assert.equal((await kit.detail(mail.id)).body, 'Meet at the dock.')
  assert.equal((await kit.detail(event.id)).body, 'Discuss the launch.')
  assert.equal((await kit.search('nothing like that', filter)).items.length, 0)
  provider.next = false
  const bounded = await kit.search('launch', {
    ...filter,
    kind: 'mail',
    from: mail.date,
    until: new Date(Date.parse(mail.date) + 1).toISOString(),
  })
  assert.equal(bounded.items.length, 1)
  assert.match(
    provider.urls.at(-1)!.searchParams.get('$filter')!,
    /receivedDateTime ge .* and receivedDateTime lt /,
  )
  provider.spoofed = true
  await assert.rejects(kit.detail(mail.id), /no longer available/)
  provider.spoofed = false
  for (const link of [
    'javascript:alert(1)',
    'https://outlook.office.com@untrusted.invalid/owa',
    'https://user@outlook.office.com/owa',
    'http://outlook.office.com/owa',
    'https://outlook.office.com/other',
  ]) {
    provider.mailLink = link
    assert.equal((await kit.detail(mail.id)).url, undefined)
  }
  provider.cancelled = true
  assert.equal((await kit.recent({ ...filter, kind: 'event' })).items.length, 0)
  await assert.rejects(kit.detail(event.id), /no longer available/)
  provider.cancelled = false
  provider.badZone = true
  await assert.rejects(kit.detail(event.id), /unsupported event time zone/)
  provider.badZone = false
  provider.allDay = true
  const wholeDay = await kit.search('', { ...filter, kind: 'event', from: '2026-12-18', until: '2026-12-19' })
  assert.equal(wholeDay.items[0].start, '2026-12-18')
  assert.equal(wholeDay.items[0].end, '2026-12-19')
  assert.equal(provider.urls.at(-1)!.searchParams.get('startDateTime'), '2026-12-17T13:00:00.000Z')
  assert.equal(
    (await kit.search('', { ...filter, kind: 'event', from: '2026-12-19', until: '2026-12-20' })).items.length,
    0,
  )
})

test('an Outlook request never reads local mail, a Gmail request never reads Outlook, and background access is opt-in', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const provider = microsoftFixture(t)
  const connected = await provider.connect(kit)
  kit.connectInbox(true)
  const run = (text: string) => sourcesFor(kit, job(store, text), zone, signal)
  provider.urls.length = 0
  for (const text of [
    'What is Outlook?',
    'How do I set up Outlook Mail?',
    'Do not read my Outlook inbox.',
    'Check my emails without checking my Gmail.',
  ]) {
    assert.equal(needsSources(job(store, text)), false, text)
  }
  for (const text of [
    'Search my Gmail for "Jacaranda"',
    'Check Google Calendar for today',
    'Read my Gmail',
    'Search my Gmail for "Outlook"',
  ]) {
    assert.deepEqual((await run(text)).items, [], text)
  }
  assert.deepEqual((await run('Search Slack for Outlook')).items, [])
  assert.deepEqual((await run('Find GitHub issues about Outlook mail')).items, [])
  assert.equal(provider.urls.length, 0)
  for (const text of [
    'Search Outlook for Jacaranda',
    'Show my Outlook inbox',
    'Find "Jacaranda" in my Outlook mail',
    'Search Microsoft 365 for "Jacaranda"',
  ]) {
    const result = await run(text)
    assert.deepEqual(
      result.items.map((i) => [i.connectorId, i.kind]),
      [[connected.id, 'mail']],
      text,
    )
  }
  assert.ok(!provider.urls.some((url) => url.pathname.includes('calendar')))
  assert.deepEqual((await run('Search my Outlook for missing-topic')).items, [])
  const cal = await run('Search my Outlook calendar for "Jacaranda".')
  assert.deepEqual(
    cal.items.map((i) => [i.connectorId, i.kind]),
    [[connected.id, 'event']],
  )
  provider.urls.length = 0
  for (const text of [
    'Check my Outlook calendar and Slack messages',
    'Check my Gmail messages and Outlook calendar',
  ]) {
    assert.deepEqual(
      (await run(text)).items.map((i) => i.kind),
      ['event'],
      text,
    )
    assert.ok(!provider.urls.some((url) => url.pathname.includes('mailFolders')), text)
  }
  provider.urls.length = 0
  const scheduled = job(store, 'Show my Outlook inbox')
  scheduled.scheduled = true
  assert.deepEqual((await sourcesFor(kit, scheduled, zone, signal)).items, [])
  await sourcesFor(kit, job(store, 'Daily brief', 'brief'), zone, signal)
  await run('Prepare me for my next meeting')
  assert.equal(provider.urls.length, 0)
  kit.workBriefs(connected.id, true)
  assert.equal((await sourcesFor(kit, scheduled, zone, signal)).items[0].connectorId, connected.id)
  kit.workBriefs(connected.id, false)
  await assert.rejects(kit.detail(cal.items[0].id, signal, true), /disabled for background/)
  assert.equal((await kit.detail(cal.items[0].id)).connectorId, connected.id)
})

test('one failing endpoint leaves the other service available and 401 triggers a single retry', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = microsoftFixture(t)
  const connected = await provider.connect(kit)
  const options = { connectorId: connected.id }
  provider.mailStatus = 429
  const partial = await kit.search('Jacaranda', options)
  assert.deepEqual(
    partial.items.map((i) => i.kind),
    ['event'],
  )
  assert.match(partial.errors[0].message, /request limit/)
  assert.doesNotMatch(JSON.stringify(partial.errors), /private-/)
  provider.mailStatus = 200
  provider.failures = 1
  assert.equal((await kit.recent({ ...options, kind: 'mail' })).items.length, 1)
  assert.equal(provider.renewals, 1)
  provider.failures = 2
  const denied = await kit.recent({ ...options, kind: 'mail' })
  assert.equal(provider.renewals, 2)
  assert.deepEqual(denied.items, [])
  assert.match(denied.errors[0].message, /denied access/)
  assert.doesNotMatch(JSON.stringify(denied), /private-/)
})

test('concurrent refreshes share the rotation and validate registration, subject and scopes before reading', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = microsoftFixture(t)
  const conn = await provider.connect(kit)
  const options = { connectorId: conn.id }
  provider.advance(3600_000)
  const [mail, calendar] = await Promise.all([
    kit.search('Jacaranda', { ...options, kind: 'mail' }),
    kit.search('Jacaranda', { ...options, kind: 'event' }),
  ])
  assert.equal(provider.renewals, 1)
  assert.equal(mail.items.length, 1)
  assert.equal(calendar.items.length, 1)
  assert.equal(provider.requested.at(-1), 'User.Read Mail.Read Calendars.Read offline_access')
  provider.urls.length = 0
  process.env.OPENDAWN_MICROSOFT_TENANT = 'consumers'
  assert.match((await kit.recent(options)).errors[0].message, /configuration changed/)
  assert.equal(provider.urls.length, 0)
  process.env.OPENDAWN_MICROSOFT_TENANT = 'common'
  provider.user = 'another-person'
  provider.advance(3600_000)
  await assert.rejects(kit.detail(mail.items[0].id), /account changed/)
  assert.ok(!provider.urls.some((u) => u.pathname.includes('/mailFolders/')))
  kit.disconnect(conn.id)
  const second = await provider.connect(kit, ['mail'])
  provider.urls.length = 0
  provider.granted = 'User.Read Mail.Read Calendars.Read'
  provider.advance(3600_000)
  const altered = await kit.search('Jacaranda', { connectorId: second.id })
  assert.match(altered.errors[0].message, /different permissions/)
  assert.deepEqual(altered.items, [])
  assert.ok(provider.urls.every((url) => url.pathname.endsWith('/token')))
})

test('disabling Outlook background access cancels in-flight reads, and disconnect cancels token refresh', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = microsoftFixture(t)
  const conn = await provider.connect(kit, ['mail'], true)
  const pause = () => {
    const started = Promise.withResolvers<URL>()
    provider.pause = (signal, url) =>
      new Promise((_, reject) => {
        started.resolve(url)
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    return started.promise
  }
  let start = pause()
  const reading = kit.recent({ connectorId: conn.id, background: true })
  assert.match((await start).pathname, /mailFolders/)
  kit.workBriefs(conn.id, false)
  assert.deepEqual((await reading).items, [])
  provider.advance(3600_000)
  start = pause()
  const refreshing = kit.recent({ connectorId: conn.id })
  assert.match((await start).pathname, /token$/)
  kit.disconnect(conn.id)
  assert.deepEqual((await refreshing).items, [])
  assert.ok(!kit.list().some((c) => c.id === conn.id))
})

test('loopback Microsoft setup never serializes device credentials, access tokens or refresh tokens', async (t) => {
  const {
    server,
    dir,
    worker: { kit },
  } = await appFixture(t)
  const origin = await listen(server)
  const provider = microsoftFixture(t, origin)
  const post = (path: string, body: unknown) =>
    fetch(origin + '/api/connectors/microsoft/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OpenDawn': '1', Origin: origin },
      body: JSON.stringify(body),
    })
  for (const body of [
    { services: [] },
    { services: ['write'] },
    { ...access, clientSecret: 'not-allowed' },
    { ...access, clientId: 'untrusted' },
  ])
    assert.equal((await post('start', body)).status, 400)
  assert.equal(provider.urls.length, 0)
  const response = await post('start', { services: ['event'] })
  assert.equal(response.status, 200)
  const start = await response.json()
  const { handle } = start
  assert.doesNotMatch(JSON.stringify(start), /private-/)
  provider.advance(start.wait)
  const result = await (await post('poll', { handle })).json()
  assert.deepEqual(result, { status: 'ready', account: provider.account })
  assert.ok(!kit.list().some((c) => c.kind === 'microsoft'))
  const denied = await post('confirm', { handle, account: 'other@example.org' })
  assert.equal(denied.ok, false)
  const connected = await (await post('confirm', { handle, account: result.account })).json()
  assert.equal(connected.work.briefs, false)
  assert.deepEqual(connected.sources, ['event'])
  const state = await (await fetch(origin + '/api/state')).text()
  for (const value of [provider.token, provider.grant, provider.device, start.code, handle]) {
    assert.ok(!state.includes(value))
    assert.ok(!JSON.stringify(connected).includes(value))
    for (const filename of ['opendawn.sqlite', 'opendawn.sqlite-wal'])
      assert.ok(!readFileSync(join(dir, filename)).includes(value))
  }
  assert.equal((await post('cancel', { handle })).status, 204)
  assert.equal((await post('poll', { handle })).ok, false)
})

test('cancelling one lookup releases that caller while the second still uses the same refresh', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = microsoftFixture(t)
  const conn = await provider.connect(kit)
  provider.advance(3600_000)
  const started = Promise.withResolvers<AbortSignal>()
  const resume = Promise.withResolvers<void>()
  provider.pause = async (signal, url) => {
    if (!url.pathname.endsWith('/token')) return
    started.resolve(signal)
    await resume.promise
  }
  const first = new AbortController()
  const reading = kit.search('Jacaranda', { connectorId: conn.id, kind: 'mail', signal: first.signal })
  const refreshSignal = await started.promise
  const other = kit.search('Jacaranda', { connectorId: conn.id, kind: 'event' })
  const aborted = assert.rejects(reading, /aborted/)
  first.abort()
  await aborted
  assert.equal(refreshSignal.aborted, false)
  resume.resolve()
  const result = await other
  assert.deepEqual(result.errors, [])
  assert.equal(result.items[0].kind, 'event')
  assert.equal(provider.renewals, 1)
})
