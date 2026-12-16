import assert from 'node:assert/strict'
import { test } from 'node:test'
import { needsSources, sourcesFor } from '../server/lookup.ts'
import { meetingCandidates } from '../server/meeting.ts'
import { enqueue } from '../server/intent.ts'
import { mainId } from '../shared/app.ts'
import { appFixture, job, idle } from './harness.ts'
import { workFixture, hubspot, deal, calendly, slack } from './work-fixture.ts'
import { availablePlugins, iconFor } from '../src/plugins/registry.ts'

const zone = 'Australia/Melbourne'
const signal = new AbortController().signal

test('HubSpot reads one pinned company or deal, requests only the displayed fields and verifies account, type and ID', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const state = workFixture(t)
  const company = await kit.connectWork(hubspot)
  assert.deepEqual(company.sources, ['record'])
  assert.equal(iconFor(company), 'hubspot')
  assert.equal(company.work?.target, 'Company #456 · Account 2048')
  assert.deepEqual(company.actions, [])
  await assert.rejects(
    kit.connectWork({ ...hubspot, target: 'https://app.hubspot.com/contacts/2048/company/456' }),
    /already connected/,
  )
  const sale = await kit.connectWork(deal)
  assert.deepEqual(
    availablePlugins(kit.list(), '', 'record').map((p) => p.key),
    ['hubspot'],
  )
  const result = await kit.search('Melbourne', { kind: 'record' })
  assert.deepEqual(result.errors, [])
  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.equal(item.title, 'Jacaranda Studio')
  assert.equal(item.url, 'https://app-eu1.hubspot.com/contacts/2048/record/0-2/456')
  assert.equal(item.body, undefined)
  const companyDetails = await kit.detail(item.id)
  assert.match(companyDetails.body!, /jacaranda\.example\.org/)
  const deals = await kit.search('qualifiedtobuy', { connectorId: sale.id })
  const dealDetails = await kit.detail(deals.items[0].id)
  assert.match(dealDetails.body!, /Close date · 2027-01-21/)
  assert.match(dealDetails.body!, /Stage ID · qualifiedtobuy/)
  assert.doesNotMatch(
    JSON.stringify([company, sale, companyDetails, dealDetails]),
    /secret|fixtureonly|private contacts|hidden notes|mobile/,
  )
  assert.deepEqual((await kit.search('secret amount')).items, [])
  state.hubDate = '2011-02-03T04:05:06Z'
  assert.deepEqual((await kit.recent({ kind: 'record' })).items, [])
  assert.equal((await kit.recent({ connectorId: company.id })).items.length, 1)
  state.hubPortal = '1024'
  await assert.rejects(kit.detail(item.id), /verify the account/)
  state.hubPortal = '2048'
  state.hubId = '457'
  await assert.rejects(kit.detail(item.id), /verify the account/)
  state.hubId = ''
  for (const url of [
    'https://app.hubspot.com/contacts/2048/record/0-3/456',
    'https://evil.invalid/contacts/2048/record/0-2/456',
  ]) {
    state.hubLink = url
    await assert.rejects(kit.detail(item.id), /verify the account/)
  }
  state.hubLink = ''
  state.hubArchived = true
  await assert.rejects(kit.detail(item.id), /verify the account/)
  kit.disconnect(company.id)
  await assert.rejects(kit.detail(item.id), /no longer available/)
})

test('Calendly verifies both read permissions, the token owner, active event identity and host membership', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const state = workFixture(t)
  state.ownerEmail = 'someone@example.org'
  await assert.rejects(kit.connectWork(calendly), /signed-in Calendly/)
  assert.deepEqual(
    state.calls.map((c) => c.pathname),
    ['/users/me'],
  )
  state.ownerEmail = calendly.target.toUpperCase()
  state.calendarStatus = 403
  await assert.rejects(kit.connectWork(calendly), /denied access/)
  assert.ok(!kit.list().some((c) => c.kind === 'calendly'))
  state.calendarStatus = 200
  const conn = await kit.connectWork(calendly)
  assert.equal(conn.work?.briefs, false)
  assert.equal(iconFor(conn), 'calendly')
  assert.deepEqual(conn.sources, ['event'])
  assert.deepEqual(conn.actions, [])
  assert.equal(state.calls.at(-1)!.searchParams.get('count'), '1')
  assert.throws(() =>
    kit.propose({
      type: 'create_event',
      connectorId: conn.id,
      title: 'No',
      start: '2027-01-01T00:00:00Z',
      end: '2027-01-01T01:00:00Z',
    }),
  )
  await assert.rejects(kit.connectWork(calendly), /already connected/)
  const found = await kit.search('Jacaranda', { provider: 'calendly' })
  assert.deepEqual(found.errors, [])
  assert.equal(found.items.length, 1)
  const item = found.items[0]
  assert.equal(item.url, 'https://calendly.com/app/scheduled_events/user/me')
  assert.equal(item.start, state.dateOfEvent)
  for (const provider of ['Apple Calendar', 'Google Calendar', 'Calendly', 'Outlook']) {
    assert.deepEqual(meetingCandidates([item], 'Prepare for my next ' + provider + ' meeting', zone, Date.now()), [
      item,
    ])
    assert.deepEqual(meetingCandidates([item], 'Prepare for my meeting with ' + provider, zone, Date.now()), [])
  }
  assert.match(item.snippet, /45 min · 2 invitees/)
  assert.doesNotMatch(
    JSON.stringify([conn, item, await kit.detail(item.id)]),
    /private|fixtureonly|hidden|untrusted|guest/,
  )
  assert.deepEqual((await kit.search('hidden notes', { connectorId: conn.id })).items, [])
  const event = state.bookingId
  state.bookingId = event.replace('0001', '0002')
  await assert.rejects(kit.detail(item.id), /no longer available/)
  state.bookingId = event
  state.bookedBy = 'https://api.calendly.com/users/ANOTHERHOST'
  await assert.rejects(kit.detail(item.id), /no longer a host/)
  assert.equal((await kit.recent({ provider: 'calendly' })).items.length, 0)
  state.bookedBy = state.host
  state.active = false
  await assert.rejects(kit.detail(item.id), /no longer active/)
  assert.deepEqual((await kit.recent({ provider: 'calendly' })).items, [])
  state.active = true
  state.host = 'https://api.calendly.com/users/ANOTHERHOST'
  await assert.rejects(kit.detail(item.id), /signed-in Calendly/)
  assert.equal(state.calls.at(-1)!.pathname, '/users/me')
  kit.disconnect(conn.id)
  await assert.rejects(kit.detail(item.id), /no longer available/)
})

test('Calendly bounds start dates, reports partial lists, rejects oversize results and ignores remote pagination links', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const state = workFixture(t)
  const conn = await kit.connectWork(calendly)
  const options = { connectorId: conn.id, from: '2026-04-05', until: '2026-04-06', timeZone: zone }
  // Melbourne switches out of daylight saving during this 25-hour civil day.
  state.dateOfEvent = '2026-04-04T13:00:00.000Z'
  state.more = true
  const first = await kit.search('Jacaranda', options)
  assert.equal(first.items.length, 1)
  assert.ok(first.truncated)
  const request = state.calls.at(-1)!
  assert.equal(request.searchParams.get('min_start_time'), '2026-04-04T12:59:59.999Z')
  assert.equal(request.searchParams.get('max_start_time'), '2026-04-05T14:00:00.000Z')
  state.dateOfEvent = '2026-04-05T14:00:00.000Z'
  assert.deepEqual((await kit.search('', options)).items, [])
  state.more = false
  const bounded = await kit.search('', { ...options, until: '2030-04-06' })
  assert.equal(bounded.truncated, true)
  assert.equal(
    Date.parse(state.calls.at(-1)!.searchParams.get('max_start_time')!) - Date.parse('2026-04-04T13:00:00Z'),
    366 * 86400000,
  )
  state.tooMany = true
  assert.match((await kit.search('', options)).errors[0].message, /invalid event list/)
})

test('business connectors reject malformed targets and cross-service credentials before requesting data', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const state = workFixture(t)
  for (const target of [
    'https://app.hubspot.com.evil.invalid/contacts/2048/record/0-2/456',
    'https://user@app.hubspot.com/contacts/2048/record/0-2/456',
    'http://app.hubspot.com/contacts/2048/record/0-2/456',
    'https://app.hubspot.com/contacts/2048/record/0-1/456',
    'https://app.hubspot.com/contacts/2048/record/0-2/456/../710',
  ])
    await assert.rejects(kit.connectWork({ ...hubspot, target }))
  for (const input of [
    { ...calendly, token: hubspot.token },
    { ...hubspot, token: calendly.token },
    { ...calendly, target: 'other@example.org\nme@example.org' },
    { ...calendly, token: 'xoxb-' + 'a'.repeat(50) },
  ])
    await assert.rejects(kit.connectWork(input))
  assert.equal(state.calls.length, 0)
  state.host = 'https://api.calendly.com/users/EXAMPLE?next=secret'
  await assert.rejects(kit.connectWork(calendly), /signed-in Calendly/)
  assert.equal(state.calls.length, 1)
})

test('named lookups stay with their provider and meeting prep requires per-connection consent for other sources', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const state = workFixture(t)
  const company = await kit.connectWork(hubspot)
  const calendar = await kit.connectWork(calendly)
  await kit.connectWork(slack)
  state.calls.length = 0
  for (const text of [
    'Explain HubSpot records',
    'How do I use my Calendly meetings?',
    'Create a mock HubSpot deal',
    'What is Calendly?',
    'Do not read HubSpot deals',
    'Search the calendar without Calendly',
  ]) {
    assert.equal(needsSources(job(store, text)), false, text)
  }
  const run = async (text: string) => sourcesFor(kit, job(store, text), zone, signal)
  for (const text of [
    'Show my Google calendar',
    'Show my Apple calendar',
    'Show my Outlook calendar',
    'Search Gmail for Calendly',
    'Search Outlook for HubSpot',
  ]) {
    assert.deepEqual((await run(text)).items, [], text)
  }
  const scheduled = job(store, 'Find Jacaranda in my HubSpot records')
  scheduled.scheduled = true
  assert.deepEqual((await sourcesFor(kit, scheduled, zone, signal)).items, [])
  const goal = job(store, 'Find my Calendly meetings')
  goal.goalThread = 'synthetic'
  assert.deepEqual((await sourcesFor(kit, goal, zone, signal)).items, [])
  assert.deepEqual((await sourcesFor(kit, job(store, 'A briefing', 'brief'), zone, signal)).items, [])
  assert.deepEqual((await run('Prepare for my next meeting')).items, [])
  assert.deepEqual((await run('Prepare me for my meeting with Calendly')).items, [])
  assert.equal(state.calls.length, 0)
  for (const [text, domain] of [
    ['Show my HubSpot records', 'api.hubapi.com'],
    ['Search HubSpot for Jacaranda', 'api.hubapi.com'],
    ['Search HubSpot for Calendly', 'api.hubapi.com'],
    ['Show my Calendly bookings', 'api.calendly.com'],
    ['Find Calendly bookings', 'api.calendly.com'],
    ['Show Calendly meetings', 'api.calendly.com'],
    ['Search Calendly for HubSpot', 'api.calendly.com'],
    ['Search Calendly for "Jacaranda"', 'api.calendly.com'],
    ['Search Slack for Calendly', 'slack.com'],
  ] as const) {
    state.calls.length = 0
    const result = await run(text)
    assert.deepEqual(result.errors, [], text)
    assert.deepEqual([...new Set(state.calls.map((c) => c.hostname))], [domain], text)
    assert.equal(result.items.length, /for (Calendly|HubSpot)/.test(text) ? 0 : 1, text)
  }
  const prep = 'Prepare me for my next Calendly meeting'
  state.calls.length = 0
  const manual = await run(prep)
  assert.equal(manual.meeting, 'ready')
  assert.deepEqual(
    manual.items.map((i) => i.kind),
    ['event'],
  )
  assert.ok(state.calls.every((c) => c.hostname === 'api.calendly.com'))
  kit.workBriefs(company.id, true)
  const related = await run(prep)
  assert.equal(related.meeting, 'ready')
  assert.deepEqual(
    related.items.map((i) => i.kind),
    ['event', 'record'],
  )
  kit.workBriefs(calendar.id, true)
  const automatic = await run('Prepare me for my next meeting')
  assert.deepEqual(
    automatic.items.map((i) => i.kind),
    ['event', 'record'],
  )
  kit.workBriefs(company.id, false)
  kit.workBriefs(calendar.id, false)
  await assert.rejects(kit.detail(manual.items[0].id, signal, true), /disabled for background/)
  await assert.rejects(kit.detail(related.items[1].id, signal, true), /disabled for background/)
  goal.compose.sourceId = manual.items[0].id
  const pinned = await sourcesFor(kit, goal, zone, signal)
  assert.deepEqual(
    pinned.items.map((i) => i.kind),
    ['event'],
  )
})

test('chat citations identify HubSpot and Calendly without exposing credentials, guests or private fields', async (t) => {
  const { worker, store, calls } = await appFixture(t)
  workFixture(t)
  for (const connection of [hubspot, calendly]) await worker.kit.connectWork(connection)
  for (const [text, kind, link] of [
    [
      'Find "Melbourne" in my HubSpot records.',
      'record',
      'https://app-eu1.hubspot.com/contacts/2048/record/0-2/456',
    ],
    ['Search Calendly for "Jacaranda".', 'event', 'https://calendly.com/app/scheduled_events/user/me'],
  ] as const) {
    const task = enqueue(store, { text, channel: mainId })
    worker.kick()
    await idle(store)
    const reply = store.need('messages', task.id)
    assert.equal(reply.status, 'done', reply.error)
    assert.equal(reply.sources?.[0].kind, kind)
    assert.equal(reply.sources?.[0].url, link)
    const prompt = calls.at(-1)!.messages.at(-1)!.content
    assert.match(prompt, /Jacaranda Studio/)
    assert.doesNotMatch(
      prompt,
      /fixtureonly|secret amount|private@example.com|hidden notes|untrusted\.invalid|host@example.com/,
    )
  }
})

test('a company or deal request avoids fetching the other HubSpot object type, including in scheduled jobs', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const state = workFixture(t)
  const company = await kit.connectWork(hubspot)
  const sale = await kit.connectWork({ ...deal, briefs: true })
  for (const [text, expected, path] of [
    ['Show my HubSpot companies', company.id, '/companies/456'],
    ['Find my HubSpot deals', sale.id, '/deals/471'],
    ['Find "Jacaranda" in my HubSpot deals', sale.id, '/deals/471'],
    ['Search HubSpot companies for Design', company.id, '/companies/456'],
    ['Show my HubSpot deal #471', sale.id, '/deals/471'],
  ] as const) {
    state.calls.length = 0
    const result = await sourcesFor(kit, job(store, text), zone, signal)
    assert.deepEqual(
      result.items.map((i) => i.connectorId),
      [expected],
      text,
    )
    assert.ok(state.calls.length && state.calls.every((c) => c.pathname.endsWith(path)), text)
  }
  state.calls.length = 0
  for (const text of ['Show my HubSpot deal #47', 'Show my HubSpot company #123456789012345678']) {
    assert.deepEqual((await sourcesFor(kit, job(store, text), zone, signal)).items, [])
  }
  assert.equal(state.calls.length, 0)
  const task = job(store, 'Show my HubSpot companies')
  task.scheduled = true
  state.calls.length = 0
  assert.deepEqual((await sourcesFor(kit, task, zone, signal)).items, [])
  assert.equal(state.calls.length, 0)
  kit.workBriefs(company.id, true)
  assert.deepEqual(
    (await sourcesFor(kit, task, zone, signal)).items.map((i) => i.connectorId),
    [company.id],
  )
})

test('disconnect and brief revocation abort active business provider requests', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const state = workFixture(t)
  for (const input of [calendly, hubspot]) {
    const conn = await kit.connectWork({ ...input, briefs: true })
    for (const operation of ['pause', 'disconnect']) {
      const { promise, resolve } = Promise.withResolvers<void>()
      state.pause = async (active) =>
        new Promise((_, reject) => {
          resolve()
          active.addEventListener('abort', () => reject(active.reason), { once: true })
        })
      const pending = kit.recent({ connectorId: conn.id, background: operation === 'pause' })
      await promise
      if (operation === 'pause') kit.workBriefs(conn.id, false)
      else kit.disconnect(conn.id)
      assert.deepEqual((await pending).items, [])
      state.pause = undefined
    }
  }
})
