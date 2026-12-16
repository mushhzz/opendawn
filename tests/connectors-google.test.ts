import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import PostalMime from 'postal-mime'
import { Connectors } from '../server/connectors/index.ts'
import type { ConnectorAction, GoogleAccess } from '../shared/connectors.ts'
import { ConnectionStore } from '../server/connectors/storage.ts'

const CALLBACK = 'http://127.0.0.1:5163/api/google/callback'
const READ = 'https://www.googleapis.com/auth/'
const GMAIL = '/gmail.googleapis.com/gmail/v1/users/me/messages'
const CALENDAR = '/www.googleapis.com/calendar/v3/calendars/primary/events'
const DRIVE = '/www.googleapis.com/drive/v3/files'
const WRITE: GoogleAccess = { services: ['gmail', 'calendar', 'drive'], sendMail: true, createEvents: true }

type Call = { url: URL; authorization?: string; method?: string; body: string }

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'opendawn-google-test-'))
  const dataDir = join(root, 'data')
  mkdirSync(dataDir)
  const db = new DatabaseSync(':memory:')
  const connectors = new Connectors(db, dataDir)
  const calls: Call[] = []
  const mode = {
    account: 'user@example.org',
    scope: '',
    grant: '',
    expiresIn: 3600,
    denied: false,
    incomplete: false,
    refuseMail: false,
    missingReceipt: false,
    expiredOnce: false,
    invalidRefresh: false,
    labels: ['INBOX', 'UNREAD', 'STARRED'],
    revision: '840578010122365513',
    received: '1797426000000',
    mailboxSubject: 'December report',
    conversation: 'quiet',
    modify: 'ok',
  }
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString('utf8')
    const url = new URL(request.url!, 'http://127.0.0.1')
    calls.push({ url, authorization: request.headers.authorization, method: request.method, body })
    const send = (value: unknown, status = 200) => {
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(value))
    }
    const path = url.pathname
    if (path === '/oauth2.googleapis.com/token') {
      const refresh = new URLSearchParams(body).get('grant_type') === 'refresh_token'
      if (refresh && mode.invalidRefresh)
        return send({ error: 'invalid_grant', description: 'never show this token' }, 400)
      return send({
        access_token: refresh ? 'refreshed-access-only' : 'sensitive-access-test',
        token_type: 'Bearer',
        scope: mode.grant || mode.scope,
        expires_in: refresh ? 3600 : mode.expiresIn,
        ...(refresh ? {} : { refresh_token: 'sensitive-refresh-test' }),
      })
    }
    if (path === '/openidconnect.googleapis.com/v1/userinfo') {
      return send({ email: mode.account, email_verified: true, sub: 'subject-' + mode.account })
    }
    if (mode.expiredOnce && request.headers.authorization === 'Bearer sensitive-access-test') {
      return send({ error: 'expired' }, 401)
    }
    if (path === GMAIL) {
      if (mode.refuseMail) return send({ error: 'test error body is private' }, 403)
      return send({
        messages: [{ id: 'mail123', threadId: 'conversation1' }],
        nextPageToken: mode.incomplete ? 'more' : undefined,
      })
    }
    const accepted = {
      id: 'approved1',
      threadId: 'conversation1',
      internalDate: '1797426010000',
      labelIds: ['SENT'],
    }
    if (path === GMAIL + '/approved1') return send(accepted)
    if (path === '/gmail.googleapis.com/gmail/v1/users/me/threads/conversation1') {
      if (mode.conversation === 'error') return send({ error: 'unavailable' }, 403)
      const received = { ...accepted, id: 'case2', internalDate: '1797426010001', labelIds: ['INBOX'] }
      const messages: unknown[] = [
        { ...received, id: 'prior', internalDate: '1797426000000' },
        { ...received, id: 'draft', labelIds: ['DRAFT'] },
        accepted,
      ]
      if (mode.conversation === 'absent') messages.pop()
      if (mode.conversation === 'reply') messages.unshift(received)
      if (mode.conversation === 'bad') messages.push({ ...received, internalDate: 'unknown' })
      if (mode.conversation === 'mismatch') messages.push({ ...received, threadId: 'another' })
      if (mode.conversation === 'sent') messages.push({ ...received, labelIds: ['SENT'] })
      return send({ id: 'conversation1', messages })
    }
    if (path === GMAIL + '/mail123') {
      const raw = Buffer.from(
        'From: Alice <alice@example.org>\r\nTo: user@example.org\r\nSubject: December report\r\n\r\nReport body with next steps',
      ).toString('base64url')
      return send({
        id: 'mail123',
        threadId: 'conversation1',
        labelIds: mode.labels,
        historyId: mode.revision,
        internalDate: mode.received,
        snippet: 'Monday &amp; Tuesday',
        ...(url.searchParams.get('format') === 'raw'
          ? { raw }
          : {
              payload: {
                headers: [
                  { name: 'Subject', value: mode.mailboxSubject },
                  { name: 'From', value: 'Alice <alice@example.org>' },
                  { name: 'To', value: 'user@example.org' },
                ],
              },
            }),
      })
    }
    if (path === GMAIL + '/mail123/modify') {
      if (mode.modify === 'denied') return send({ error: 'private provider response' }, 401)
      if (mode.modify === 'forbidden') return send({ error: 'private provider response' }, 403)
      if (mode.modify === 'failed') return send({ error: 'private provider response' }, 503)
      const archive = body === JSON.stringify({ removeLabelIds: ['INBOX'] })
      const restore = body === JSON.stringify({ addLabelIds: ['INBOX'] })
      if (request.method !== 'POST' || !(archive || restore)) return send({ error: 'wrong method or label' }, 400)
      if (mode.modify !== 'unchanged') {
        mode.labels = archive ? mode.labels.filter((l) => l !== 'INBOX') : [...mode.labels, 'INBOX']
        mode.revision = String(BigInt(mode.revision) + 1n)
      }
      if (mode.modify === 'lost') return response.destroy()
      if (mode.modify === 'sparse') return send({ id: 'mail123' })
      return send({
        id: mode.modify === 'mismatch' ? 'another' : 'mail123',
        historyId: mode.revision,
        labelIds: mode.labels,
      })
    }
    if (path === GMAIL + '/send') {
      if (mode.denied) return send({ status: 'denied', reason: 'secret body' }, 403)
      return send(mode.missingReceipt ? { status: 'maybe' } : { id: 'sent1', threadId: 'sentThread1' })
    }
    if (path === CALENDAR && request.method === 'POST')
      return send({
        id: 'event-created',
        status: 'confirmed',
        htmlLink: 'https://calendar.google.com/calendar/event?eid=demo',
      })
    if (path === CALENDAR || path === CALENDAR + '/event-a') {
      const event = {
        id: 'event-a',
        summary: 'Planning',
        location: 'Room 1',
        attendees: [{ email: 'alice@example.org' }],
        description: '<b>Bring notes</b>',
        start: { dateTime: '2026-12-17T13:00:00+11:00' },
        end: { dateTime: '2026-12-17T13:30:00+11:00' },
        htmlLink: 'javascript:unsafe',
      }
      return send(path === CALENDAR ? { items: [event, { id: 'excluded', status: 'cancelled' }] } : event)
    }
    if (path === DRIVE || path === DRIVE + '/doc123') {
      const file = {
        id: 'doc123',
        name: 'Plan',
        mimeType: 'application/vnd.google-apps.document',
        webViewLink: 'https://docs.google.com/document/d/doc123/edit',
        modifiedTime: '2026-12-16T14:00:00Z',
      }
      return send(path === DRIVE ? { files: [file] } : file)
    }
    if (path === DRIVE + '/doc123/export') {
      response.writeHead(200, { 'Content-Type': 'text/plain' })
      return response.end('Quarterly planning notes')
    }
    return send({ error: 'unexpected endpoint' }, 404)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const originalFetch = globalThis.fetch
  const originalId = process.env.OPENDAWN_GOOGLE_CLIENT_ID
  const originalSecret = process.env.OPENDAWN_GOOGLE_CLIENT_SECRET
  process.env.OPENDAWN_GOOGLE_CLIENT_ID = 'test-client-id'
  process.env.OPENDAWN_GOOGLE_CLIENT_SECRET = 'client-secret-never-exposed'
  // No Google request can leave this process. Every fetch is sent to our ephemeral loopback fixture.
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    assert.equal(url.protocol, 'https:')
    assert.equal(init?.redirect, 'error')
    return originalFetch(origin + '/' + url.host + url.pathname + url.search, init)
  }
  t.after(() => {
    globalThis.fetch = originalFetch
    if (originalId === undefined) delete process.env.OPENDAWN_GOOGLE_CLIENT_ID
    else process.env.OPENDAWN_GOOGLE_CLIENT_ID = originalId
    if (originalSecret === undefined) delete process.env.OPENDAWN_GOOGLE_CLIENT_SECRET
    else process.env.OPENDAWN_GOOGLE_CLIENT_SECRET = originalSecret
    server.closeAllConnections()
    server.close()
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const start = (access?: GoogleAccess) => {
    const url = new URL(connectors.beginGoogle(CALLBACK, access).url)
    mode.scope = url.searchParams.get('scope')!
    return url
  }
  const login = (access?: GoogleAccess) =>
    connectors.finishGoogle('test-code', start(access).searchParams.get('state')!)
  return { start, login, mode, calls, connectors, db, dataDir }
}

test('Google OAuth uses a one-time PKCE challenge, a loopback redirect and granular read-only scopes', async (t) => {
  const { start, mode, calls, connectors, db } = await fixture(t)
  assert.equal(connectors.options().googleConfigured, true)
  assert.throws(() => connectors.beginGoogle('https://invalid.example/callback'), /local HTTP/)
  assert.throws(() => connectors.beginGoogle('http://user@127.0.0.1:5000/login'), /local HTTP/)
  assert.throws(() => connectors.beginGoogle(CALLBACK, { services: [] }), /Choose Gmail/)
  const url = start()
  assert.equal(url.origin, 'https://accounts.google.com')
  assert.equal(url.searchParams.get('response_type'), 'code')
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('access_type'), 'offline')
  assert.ok(!url.href.includes('client-secret'))
  assert.ok(mode.scope.includes('gmail.readonly'))
  assert.ok(mode.scope.includes('drive.readonly'))
  assert.ok(!mode.scope.includes('gmail.send'))
  assert.ok(!mode.scope.includes('gmail.modify'))
  assert.ok(mode.scope.includes('calendar.events.owned.readonly'))
  await assert.rejects(connectors.finishGoogle('code', 'wrong'), /state/)
  assert.equal(calls.length, 0)
  const state = url.searchParams.get('state')!
  mode.grant = 'openid email ' + READ + 'gmail.readonly'
  const account = await connectors.finishGoogle('code', state)
  assert.equal(account.name, mode.account)
  assert.deepEqual(account.sources, ['mail'])
  assert.deepEqual(account.actions, [])
  const form = new URLSearchParams(calls[0].body)
  assert.equal(form.get('redirect_uri'), CALLBACK)
  assert.equal(form.get('code'), 'code')
  assert.equal(
    createHash('sha256').update(form.get('code_verifier')!).digest('base64url'),
    url.searchParams.get('code_challenge'),
  )
  assert.equal(calls[1].authorization, 'Bearer sensitive-access-test')
  await assert.rejects(connectors.finishGoogle('code', state), /state/)
  const stored = JSON.stringify([
    db.prepare('SELECT * FROM opendawn_connector').all(),
    connectors.list(),
    connectors.options(),
  ])
  assert.doesNotMatch(stored, /sensitive-|client-secret|subject-user/)
  assert.throws(
    () =>
      connectors.propose({
        type: 'send_email',
        connectorId: account.id,
        to: ['a@example.org'],
        subject: 'Send',
        body: 'No permission',
      }),
    /unavailable/,
  )
  mode.grant = 'openid email'
  await assert.rejects(connectors.finishGoogle('code', start().searchParams.get('state')!), /did not grant/)
})

test('Google searches Gmail, Calendar, Drive and opens real records through the provider contract', async (t) => {
  const { login, calls, connectors, mode, db, dataDir } = await fixture(t)
  mode.expiresIn = 5
  const account = await login()
  const resumed = new Connectors(db, dataDir)
  const found = await resumed.search("quinn's paper\\essay", {
    connectorId: account.id,
    from: '2026-12-17',
    until: '2026-12-18',
    timeZone: 'Australia/Melbourne',
  })
  assert.deepEqual(found.errors, [])
  assert.deepEqual(
    found.items.map((item) => item.kind),
    ['event', 'mail', 'file'],
  )
  assert.equal(calls.filter((call) => call.url.pathname === '/oauth2.googleapis.com/token').length, 2)
  const refresh = calls.find((call) => call.body.includes('grant_type=refresh_token'))!
  assert.equal(new URLSearchParams(refresh.body).get('refresh_token'), 'sensitive-refresh-test')
  const gmail = calls.find((call) => call.url.pathname === GMAIL)!
  assert.equal(gmail.authorization, 'Bearer refreshed-access-only')
  assert.ok(gmail.url.searchParams.get('q')?.includes('after:' + (Date.parse('2026-12-16T13:00Z') / 1000 - 1)))
  const calendar = calls.find((call) => call.url.pathname === CALENDAR)!
  assert.equal(calendar.url.searchParams.get('timeMin'), '2026-12-16T13:00:00.000Z')
  assert.equal(calendar.url.searchParams.get('timeMax'), '2026-12-17T13:00:00.000Z')
  assert.equal(calendar.url.searchParams.get('singleEvents'), 'true')
  const drive = calls.find((call) => call.url.pathname === DRIVE)!
  assert.ok(drive.url.searchParams.get('q')!.includes("quinn\\'s paper\\\\essay"))
  const [event, mail, file] = found.items
  assert.equal(mail.unread, true)
  assert.equal(mail.title, 'December report')
  assert.equal(mail.snippet, 'Monday & Tuesday')
  assert.equal(mail.from, 'Alice <alice@example.org>')
  assert.equal(event.url, undefined)
  assert.equal(event.location, 'Room 1')
  assert.equal(file.url, 'https://docs.google.com/document/d/doc123/edit')
  assert.equal((await resumed.detail(mail.id)).body, 'Report body with next steps')
  assert.equal((await resumed.detail(event.id)).body, 'Bring notes')
  assert.equal((await resumed.detail(file.id)).body, 'Quarterly planning notes')
  assert.equal(calls.at(-1)?.url.searchParams.get('mimeType'), 'text/plain')
  mode.refuseMail = true
  const partial = await resumed.search('')
  assert.equal(partial.errors.length, 1)
  assert.equal(partial.items.length, 2)
  assert.doesNotMatch(JSON.stringify(partial.errors), /private/)
  connectors.disconnect(account.id)
  await assert.rejects(resumed.detail(mail.id), /no longer available/)
})

test('only an approved MIME message is sent, HTML is plain text and failures never claim delivery', async (t) => {
  const { login, connectors, calls, mode } = await fixture(t)
  const account = await login(WRITE)
  assert.deepEqual(account.actions, ['send_email', 'create_event'])
  const input: ConnectorAction = {
    type: 'send_email',
    connectorId: account.id,
    subject: 'Résumé 📅 '.repeat(18).trim(),
    body: 'Hi Zoë,\n\n€42 <b>review</b>.',
    to: ['alice@example.org'],
    cc: ['person+ops@example.org'],
  }
  const proposal = connectors.propose(input)
  assert.match(proposal.preview, /Cc: person\+ops@example.org/)
  assert.equal(calls.filter((call) => call.url.pathname === GMAIL + '/send').length, 0)
  for (const to of [['x@example.org\r\nBcc: y@example.org'], ['a@example.org, b@example.org'], []]) {
    assert.throws(() => connectors.propose({ ...input, to }))
  }
  assert.throws(() => connectors.propose({ ...input, subject: 'Subject\r\nBcc: bad' }))
  const receipt = await connectors.executeApproved(JSON.parse(JSON.stringify(proposal)), 'approved-1')
  assert.equal(receipt.id, 'sent1')
  assert.match(receipt.message, /accepted/)
  const outgoing = calls.at(-1)!
  assert.equal(outgoing.method, 'POST')
  assert.equal(outgoing.url.pathname, GMAIL + '/send')
  const raw = JSON.parse(outgoing.body).raw
  assert.match(raw, /^[A-Za-z0-9_-]+$/)
  const parsed = await PostalMime.parse(Buffer.from(raw, 'base64url'))
  assert.equal(parsed.from?.address, mode.account)
  assert.equal(parsed.to?.[0].address, 'alice@example.org')
  assert.equal(parsed.cc?.[0].address, 'person+ops@example.org')
  assert.equal(parsed.subject, input.subject)
  assert.equal(parsed.text?.trim().replace(/\r\n/g, '\n'), input.body)
  assert.equal(parsed.html, undefined)
  await assert.rejects(connectors.executeApproved(proposal, 'retry'), /already been used/)
  mode.missingReceipt = true
  await assert.rejects(connectors.executeApproved(connectors.propose(input), 'no-receipt'), /did not confirm/)
  mode.missingReceipt = false
  mode.denied = true
  const failed = connectors.propose(input)
  await assert.rejects(connectors.executeApproved(failed, 'denied'), /denied access/)
  await assert.rejects(connectors.executeApproved(failed, 'try-again'), /already been used/)
  assert.equal(calls.filter((call) => call.url.pathname === GMAIL + '/send').length, 3)
})

test('event actions validate real dates, identify invitations and submit approved details to the primary calendar', async (t) => {
  const { login, connectors, calls } = await fixture(t)
  const account = await login({ services: ['calendar'], createEvents: true })
  const action: ConnectorAction = {
    type: 'create_event',
    connectorId: account.id,
    title: 'Team check-in',
    attendees: ['alex@example.org'],
    location: 'Room 2',
    description: 'Plan next steps',
    start: '2026-12-17T13:00:00+11:00',
    end: '2026-12-17T13:45:00+11:00',
    timeZone: 'Australia/Melbourne',
  }
  assert.throws(() => connectors.propose({ ...action, end: action.start }))
  assert.throws(() => connectors.propose({ ...action, start: '2026-12-16' }))
  assert.throws(() => connectors.propose({ ...action, start: '2026-12-17T12:00:00' }))
  const proposal = connectors.propose(action)
  assert.match(proposal.preview, /Email invitations to: alex@example.org/)
  const result = await connectors.executeApproved(JSON.parse(JSON.stringify(proposal)), 'invite')
  assert.equal(result.id, 'event-created')
  const post = calls.at(-1)!
  assert.equal(post.url.pathname, CALENDAR)
  assert.equal(post.url.searchParams.get('sendUpdates'), 'all')
  assert.deepEqual(JSON.parse(post.body), {
    summary: action.title,
    description: action.description,
    location: 'Room 2',
    start: { dateTime: '2026-12-17T02:00:00.000Z', timeZone: action.timeZone },
    end: { dateTime: '2026-12-17T02:45:00.000Z', timeZone: action.timeZone },
    attendees: [{ email: 'alex@example.org' }],
  })
  const allDay = connectors.propose({ ...action, attendees: [], start: '2026-12-17', end: '2026-12-18' })
  assert.match(allDay.preview, /exclusive/)
  await connectors.executeApproved(allDay, 'all-day')
  assert.deepEqual(JSON.parse(calls.at(-1)!.body).start, { date: '2026-12-17' })
  assert.equal(calls.at(-1)!.url.searchParams.has('sendUpdates'), false)
})

test('multiple accounts, reauthorization and expired credentials do not reuse stale authority', async (t) => {
  const { login, connectors, mode, calls } = await fixture(t)
  const first = await login(WRITE)
  const obsolete = connectors.propose({
    type: 'send_email',
    connectorId: first.id,
    subject: 'Stale',
    body: 'Never sent',
    to: ['x@example.org'],
  })
  const refreshed = await login({ services: ['gmail'] })
  assert.notEqual(first.id, refreshed.id)
  assert.equal(connectors.list().length, 1)
  await assert.rejects(connectors.executeApproved(obsolete, 'stale'), /no longer available/)
  mode.account = 'another@example.org'
  const other = await login({ services: ['drive'] })
  assert.equal(connectors.list().length, 2)
  mode.expiredOnce = true
  const result = await connectors.search('', { connectorId: other.id })
  assert.deepEqual(result.errors, [])
  assert.deepEqual(
    result.items.map((item) => item.kind),
    ['file'],
  )
  assert.equal(calls.filter((call) => call.url.pathname === DRIVE).length, 2)
  mode.invalidRefresh = true
  const failed = await connectors.search('', { connectorId: refreshed.id })
  assert.equal(failed.errors.length, 1)
  assert.doesNotMatch(JSON.stringify(failed), /never show|sensitive|client-secret/)
  assert.equal(calls.filter((call) => call.url.pathname === GMAIL + '/send').length, 0)
})

const archivePermission: GoogleAccess = { services: ['gmail'], modifyInbox: true }
const gmailPosts = (calls: Call[]) => calls.filter((c) => c.method === 'POST' && c.url.pathname.startsWith(GMAIL))
async function inboxId(connectors: Connectors, connectorId: string) {
  const recent = await connectors.recent({
    connectorId,
    kind: 'mail',
    from: '2026-12-01',
    until: '2027-01-01',
    timeZone: 'UTC',
  })
  assert.deepEqual(recent.errors, [])
  assert.equal(recent.items.length, 1)
  assert.equal(recent.items[0].inInbox, true)
  return recent.items[0].id
}

test('Gmail archiving needs a separate opted-in grant and can never implicitly enable sending', async (t) => {
  const { connectors, mode, login, start, calls } = await fixture(t)
  start({ services: ['drive'], modifyInbox: true })
  assert.ok(!mode.scope.includes('gmail.'))
  mode.grant = 'openid email ' + READ + 'gmail.readonly'
  const partial = await login(archivePermission)
  assert.ok(mode.scope.includes(READ + 'gmail.modify'))
  assert.ok(!mode.scope.includes('gmail.readonly') && !mode.scope.includes('gmail.send'))
  assert.ok(!partial.google?.modifyInbox)
  const old = await inboxId(connectors, partial.id)
  const count = calls.length
  await assert.rejects(connectors.proposeGmailInbox({ operation: 'archive', sourceId: old }), /Enable reviewed/)
  assert.equal(calls.length, count)
  mode.grant = 'openid email ' + READ + 'gmail.modify ' + READ + 'gmail.send'
  const implicit = await login({ services: ['gmail'] })
  assert.ok(!implicit.google?.modifyInbox)
  assert.equal(implicit.google?.sendMail, false)
  assert.deepEqual(implicit.actions, [])
  const inbox = await login(archivePermission)
  assert.equal(inbox.google?.modifyInbox, true)
  assert.equal(inbox.google?.sendMail, false)
  assert.deepEqual(inbox.actions, [])
  assert.throws(
    () => connectors.propose({ type: 'gmail_inbox', connectorId: inbox.id } as unknown as ConnectorAction),
    /unavailable/,
  )
  const id = await inboxId(connectors, inbox.id)
  const proposed = await connectors.proposeGmailInbox({ operation: 'archive', sourceId: id })
  const both = await login({ ...archivePermission, sendMail: true })
  assert.ok(mode.scope.includes(READ + 'gmail.send'))
  assert.ok(mode.scope.includes(READ + 'gmail.modify'))
  assert.equal(both.google?.modifyInbox, true)
  assert.deepEqual(both.actions, ['send_email'])
  await assert.rejects(connectors.executeGmailInboxApproved(proposed, 'old'), /no longer available/)
  assert.equal(gmailPosts(calls).length, 0)
})

test('Gmail archives one message, never the thread, and only its matching receipt can restore it once', async (t) => {
  const { connectors, login, calls, mode, db, dataDir } = await fixture(t)
  const account = await login(archivePermission)
  const sourceId = await inboxId(connectors, account.id)
  const request = { operation: 'archive' as const, sourceId }
  const proposal = await connectors.proposeGmailInbox(request)
  assert.equal(proposal.action.connectorId, account.id)
  assert.equal(proposal.action.sourceId, sourceId)
  assert.equal(proposal.action.historyId, mode.revision)
  assert.equal(proposal.action.operation, 'archive')
  for (const text of [account.name, 'Alice <alice@example.org>', 'December report', 'All Mail']) {
    assert.ok(proposal.preview.includes(text))
  }
  assert.ok(!proposal.preview.includes('Report body'))
  const duplicate = await connectors.proposeGmailInbox(request)
  assert.notEqual(duplicate.id, proposal.id)
  assert.equal(gmailPosts(calls).length, 0)
  const result = await connectors.executeGmailInboxApproved(proposal, 'first-approval')
  assert.ok(result.receipt)
  const receipt = result.receipt
  const archivedRevision = mode.revision
  assert.deepEqual(mode.labels, ['UNREAD', 'STARRED'])
  assert.ok(!(await connectors.detail(sourceId)).inInbox)
  const restarted = new Connectors(db, dataDir)
  await assert.rejects(restarted.executeGmailInboxApproved(proposal, 'replay'), { code: 'duplicate' })
  await assert.rejects(restarted.executeGmailInboxApproved(duplicate, 'competing'), { code: 'duplicate' })
  await assert.rejects(restarted.proposeGmailInbox(request), /changed/)
  const undo = { operation: 'restore' as const, sourceId, receipt }
  for (const bad of [receipt + 'x', 'forged', '123.' + 'x'.repeat(43), receipt.replace(/^\d+/, '3456')]) {
    const before = calls.length
    await assert.rejects(restarted.proposeGmailInbox({ ...undo, receipt: bad }), { code: 'denied' })
    assert.equal(calls.length, before)
  }
  mode.account = 'second@example.org'
  const other = await login(archivePermission)
  const wrongId = new ConnectionStore(db, dataDir).itemId({
    id: 'mail123',
    connectorId: other.id,
    kind: 'mail',
    title: '',
    source: 'Other',
    date: '',
    snippet: '',
  })
  await assert.rejects(restarted.proposeGmailInbox({ ...undo, sourceId: wrongId }), /confirmed archive/)
  mode.revision = String(BigInt(archivedRevision) + 1n)
  await assert.rejects(restarted.proposeGmailInbox(undo), /changed/)
  mode.revision = archivedRevision
  const restore = await restarted.proposeGmailInbox(undo)
  assert.match(restore.preview, /back to Inbox/)
  assert.ok(!JSON.stringify(restore).includes(receipt))
  await assert.rejects(restarted.executeGmailInboxApproved(restore, 'first-approval'), { code: 'duplicate' })
  const restored = await restarted.executeGmailInboxApproved(restore, 'undo-approval')
  assert.equal(restored.receipt, undefined)
  assert.deepEqual(mode.labels, ['UNREAD', 'STARRED', 'INBOX'])
  await assert.rejects(restarted.proposeGmailInbox(undo), /changed/)
  await assert.rejects(restarted.executeGmailInboxApproved(restore, 'undo-replay'), { code: 'duplicate' })
  // Even a stale provider snapshot cannot resurrect a previously used restoration.
  mode.revision = archivedRevision
  mode.labels = ['UNREAD']
  await assert.rejects(restarted.proposeGmailInbox(undo), { code: 'duplicate' })
  const writes = gmailPosts(calls)
  assert.deepEqual(
    writes.map((w) => JSON.parse(w.body)),
    [{ removeLabelIds: ['INBOX'] }, { addLabelIds: ['INBOX'] }],
  )
  assert.ok(
    writes.every(
      (w) =>
        w.url.pathname === GMAIL + '/mail123/modify' &&
        w.url.search === '' &&
        w.authorization === 'Bearer sensitive-access-test',
    ),
  )
  assert.ok(!calls.some((c) => c.url.pathname.includes('/threads/')))
})

test('Gmail rejects forged or stale reviews, arbitrary labels, forbidden folders, denied scopes and old messages', async (t) => {
  const { connectors, login, calls, mode, db, dataDir } = await fixture(t)
  const account = await login(archivePermission)
  const sourceId = await inboxId(connectors, account.id)
  const request = { operation: 'archive' as const, sourceId }
  await assert.rejects(connectors.proposeGmailInbox({ ...request, sourceId: sourceId + 'x' }), /Invalid source/)
  await assert.rejects(
    connectors.proposeGmailInbox({ ...request, addLabelIds: ['TRASH'] } as typeof request),
    /Choose one/,
  )
  await assert.rejects(connectors.proposeGmailInbox({ operation: 'restore', sourceId, receipt: '' }), /Choose one/)
  for (const label of ['SPAM', 'DRAFT', 'TRASH']) {
    mode.labels = ['INBOX', label]
    await assert.rejects(connectors.proposeGmailInbox(request), /Trash/)
  }
  mode.labels = ['INBOX', 'STARRED']
  const proposal = await connectors.proposeGmailInbox(request)
  const before = calls.length
  for (const tampered of [
    { ...proposal, title: 'Different' },
    { ...proposal, preview: 'Different' },
    { ...proposal, signature: 'forged' },
    { ...proposal, action: { ...proposal.action, operation: 'restore' as const } },
    { ...proposal, action: { ...proposal.action, historyId: '123' } },
    { ...proposal, action: { ...proposal.action, sourceId: sourceId + '!' } },
  ]) {
    await assert.rejects(connectors.executeGmailInboxApproved(tampered, 'invalid'), /review changed/)
  }
  const expired = { ...proposal, createdAt: new Date(Date.now() - 11 * 60_000).toISOString() }
  expired.signature = new ConnectionStore(db, dataDir).signInbox(expired)
  await assert.rejects(connectors.executeGmailInboxApproved(expired, 'old'), /expired/)
  assert.equal(calls.length, before)
  mode.mailboxSubject = 'Another subject'
  await assert.rejects(connectors.executeGmailInboxApproved(proposal, 'subject'), /changed/)
  mode.mailboxSubject = 'December report'
  mode.revision = '999999999999999999'
  await assert.rejects(connectors.executeGmailInboxApproved(proposal, 'revision'), /changed/)
  mode.revision = proposal.action.historyId
  mode.labels = ['UNREAD']
  await assert.rejects(connectors.executeGmailInboxApproved(proposal, 'removed'), /changed/)
  mode.labels = ['INBOX', 'SPAM']
  await assert.rejects(connectors.executeGmailInboxApproved(proposal, 'spam'), /Spam/)
  mode.labels = ['INBOX']
  await assert.rejects(connectors.executeGmailInboxApproved(proposal, 'cancel', AbortSignal.abort()), {
    name: 'AbortError',
  })
  connectors.disconnect(account.id)
  await assert.rejects(connectors.executeGmailInboxApproved(proposal, 'detached'), /no longer available/)
  assert.equal(gmailPosts(calls).length, 0)
  assert.ok(
    calls
      .filter((c) => c.url.pathname === GMAIL + '/mail123')
      .every((c) => c.url.searchParams.get('format') === 'metadata'),
  )
})

test('Gmail mutation failures and lost responses cannot be retried even through a second review', async (t) => {
  const { connectors, mode, login, calls } = await fixture(t)
  for (const response of ['denied', 'forbidden', 'failed', 'lost', 'mismatch', 'unchanged']) {
    mode.modify = response
    mode.labels = ['INBOX']
    const account = await login(archivePermission)
    const sourceId = await inboxId(connectors, account.id)
    const proposal = await connectors.proposeGmailInbox({ operation: 'archive', sourceId })
    const duplicate = await connectors.proposeGmailInbox({ operation: 'archive', sourceId })
    const tokenCalls = calls.filter((c) => c.url.pathname === '/oauth2.googleapis.com/token').length
    const previous = gmailPosts(calls).length
    await assert.rejects(connectors.executeGmailInboxApproved(proposal, 'test-' + response), /couldn’t confirm/)
    await assert.rejects(connectors.executeGmailInboxApproved(duplicate, 'retry-' + response), {
      code: 'duplicate',
    })
    assert.equal(gmailPosts(calls).length, previous + 1)
    assert.equal(calls.filter((c) => c.url.pathname === '/oauth2.googleapis.com/token').length, tokenCalls)
  }
})

test('Gmail concurrent reviews reserve the same revision once and sparse confirmations use a read-only follow-up', async (t) => {
  const { connectors, mode, login, calls } = await fixture(t)
  mode.modify = 'sparse'
  const account = await login(archivePermission)
  const sourceId = await inboxId(connectors, account.id)
  const command = { operation: 'archive' as const, sourceId }
  const [one, two] = await Promise.all([
    connectors.proposeGmailInbox(command),
    connectors.proposeGmailInbox(command),
  ])
  const results = await Promise.allSettled([
    connectors.executeGmailInboxApproved(one, 'first'),
    connectors.executeGmailInboxApproved(two, 'second'),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled' && r.value.receipt).length, 1)
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1)
  assert.equal(gmailPosts(calls).length, 1)
  assert.equal(calls.at(-1)?.method, 'GET')
  assert.equal(calls.at(-1)?.url.searchParams.get('format'), 'metadata')
})

test('Inbox service issues a review only for a displayed row and keeps a successful restore receipt private across reloads', async (t) => {
  const { Inbox } = await import('../server/inbox.ts')
  const { Store } = await import('../server/store.ts')
  const { connectors, mode, login, dataDir, calls } = await fixture(t)
  const account = await login(archivePermission)
  mode.received = String(Date.now() - 60_000)
  const store = new Store(join(dataDir, 'inbox-fixture'))
  try {
    const inbox = new Inbox(store, connectors)
    const listing = await inbox.list()
    assert.equal(listing.rows.length, 1)
    const [mail] = listing.rows
    assert.equal(mail.gmail, 'archive')
    await assert.rejects(inbox.review(mail.sourceId, 'archive'), /expired/)
    await assert.rejects(inbox.review(mail.key, 'restore'), /unavailable/)
    const cancelled = await inbox.review(mail.key, 'archive')
    inbox.cancel(cancelled.id)
    await assert.rejects(inbox.approve(cancelled.id), /fresh review/)
    assert.equal(gmailPosts(calls).length, 0)
    const review = await inbox.review(mail.key, 'archive')
    assert.deepEqual(Object.keys(review).sort(), ['id', 'operation', 'preview', 'title'])
    assert.match(review.preview, /December report/)
    assert.ok(review.preview.includes(account.name))
    const archived = await inbox.approve(review.id)
    assert.deepEqual(Object.keys(archived), ['message'])
    await assert.rejects(inbox.approve(review.id), /fresh review/)
    const reloaded = new Inbox(store, connectors)
    const done = await reloaded.list()
    assert.equal(done.rows.length, 1)
    assert.equal(done.rows[0].gmail, 'restore')
    assert.ok(!JSON.stringify(done).includes('receipt'))
    assert.ok(!JSON.stringify(done).includes(mode.revision))
    const undo = await reloaded.review(done.rows[0].key, 'restore')
    assert.deepEqual(Object.keys(undo).sort(), ['id', 'operation', 'preview', 'title'])
    await reloaded.approve(undo.id)
    assert.equal((await reloaded.list()).rows[0].gmail, 'archive')
    assert.equal(gmailPosts(calls).length, 2)
  } finally {
    store.close()
  }
})

test('a refreshed token cannot retain Gmail archive access after a permission downgrade', async (t) => {
  const { connectors, db, dataDir, login, mode, calls } = await fixture(t)
  mode.expiresIn = 5
  const account = await login(archivePermission)
  const sourceId = new ConnectionStore(db, dataDir).itemId({
    id: 'mail123',
    connectorId: account.id,
    kind: 'mail',
    title: '',
    source: 'Inbox',
    date: '',
    snippet: '',
  })
  mode.grant = 'openid email ' + READ + 'gmail.readonly'
  await assert.rejects(connectors.proposeGmailInbox({ operation: 'archive', sourceId }), /permissions changed/)
  assert.equal(gmailPosts(calls).length, 0)
})

test('one receipt checks Gmail activity using two metadata projections and no bodies or headers', async (t) => {
  const { connectors, login, calls, mode } = await fixture(t)
  const account = await login({ services: ['gmail'], sendMail: true })
  const check = () => connectors.threadActivity(account.id, 'approved1', AbortSignal.timeout(10000))
  const n = calls.length
  assert.equal(await check(), false)
  assert.equal(calls.length, n + 2)
  const checked = calls.slice(n)
  assert.deepEqual(
    checked.map((c) => c.url.pathname),
    [GMAIL + '/approved1', '/gmail.googleapis.com/gmail/v1/users/me/threads/conversation1'],
  )
  for (const { method, url, body } of checked) {
    assert.equal(method, 'GET')
    assert.equal(body, '')
    assert.equal(url.searchParams.get('format'), 'metadata')
    assert.match(
      url.searchParams.get('fields')!,
      /^(?:id,threadId,internalDate,labelIds|id,messages\(id,threadId,internalDate,labelIds\))$/,
    )
  }
  for (const name of ['reply', 'sent']) {
    mode.conversation = name
    assert.equal(await check(), true, name)
  }
  for (const name of ['absent', 'bad', 'mismatch', 'error']) {
    mode.conversation = name
    await assert.rejects(check)
  }
  const before = calls.length
  await assert.rejects(() => connectors.threadActivity(account.id, '../other', new AbortController().signal))
  assert.equal(calls.length, before)
  const replacement = await login({ services: ['calendar'] })
  const end = calls.length
  await assert.rejects(check)
  await assert.rejects(() => connectors.threadActivity(replacement.id, 'approved1', new AbortController().signal))
  assert.equal(calls.length, end)
})

test('Gmail keeps sent mail limited to opted-in background metadata and excludes draft, trash and spam', async (t) => {
  const { connectors, mode, login, calls } = await fixture(t)
  const account = await login({ services: ['gmail'] })
  const options = {
    connectorId: account.id,
    kind: 'mail' as const,
    from: '2026-12-01',
    until: '2027-01-01',
    timeZone: 'UTC',
    includeSent: true,
  }
  const query = () => calls.findLast((c) => c.url.pathname === GMAIL)?.url.searchParams.get('q')
  const input = await connectors.recent(options)
  assert.ok(query()?.startsWith('in:inbox '))
  assert.equal(input.items[0].threadId, 'conversation1')
  assert.equal(input.items[0].sentByMe, false)
  mode.labels = ['SENT']
  const auto = { ...options, background: true }
  const sent = await connectors.recent(auto)
  assert.ok(query()?.startsWith('{in:inbox in:sent} '))
  assert.equal(sent.items[0].sentByMe, true)
  for (const label of ['DRAFT', 'SPAM', 'TRASH']) {
    mode.labels = ['SENT', label]
    assert.deepEqual((await connectors.recent(auto)).items, [])
  }
  assert.equal(gmailPosts(calls).length, 0)
  assert.ok(
    calls
      .filter((c) => c.url.pathname === GMAIL + '/mail123')
      .every((c) => c.url.searchParams.get('format') === 'metadata'),
  )
})
