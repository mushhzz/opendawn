import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { Connectors } from '../server/connectors/index.ts'
import type { MicrosoftAccess } from '../shared/connectors.ts'

const appId = '2655daaa-a83c-4197-972f-3d05a613576c'
const device = 'private-device-fixture'
const grant = 'private-refresh-fixture'
const token = 'private-access-fixture'
const account = 'maya@example.org'
const user = 'account-47'
const mailId = 'AA+fixture/123=='
const eventId = 'AB+event/987=='
const mailbox = (address: string) => ({ emailAddress: { address } })
const utc = (time: number) => ({ dateTime: new Date(time).toISOString().replace('Z', '0000'), timeZone: 'UTC' })

/** Controlled auth and Graph responses. The only allowed passthrough is the test's own loopback origin. */
export function microsoftFixture(t: TestContext, loopback?: string) {
  const prev = {
    OPENDAWN_MICROSOFT_CLIENT_ID: process.env.OPENDAWN_MICROSOFT_CLIENT_ID,
    OPENDAWN_MICROSOFT_TENANT: process.env.OPENDAWN_MICROSOFT_TENANT,
  }
  process.env.OPENDAWN_MICROSOFT_CLIENT_ID = appId
  process.env.OPENDAWN_MICROSOFT_TENANT = 'common'
  const native = globalThis.fetch
  const now = Date.now
  let offset = 0
  t.mock.method(Date, 'now', () => now() + offset)
  const day = now() - 3600_000
  const meeting = now() + 1800_000
  const failures: unknown[] = []
  const state = {
    appId,
    account,
    user,
    device,
    token,
    grant,
    urls: [] as URL[],
    bodyPreferences: [] as string[],
    requested: [] as string[],
    granted: undefined as undefined | string,
    verification: 'https://microsoft.com/devicelogin',
    pending: [] as string[],
    next: false,
    allDay: false,
    cancelled: false,
    badZone: false,
    spoofed: false,
    mailLink: 'https://outlook.office.com/owa/?ItemID=fixture',
    mailStatus: 200,
    failures: 0,
    renewals: 0,
    pause: undefined as undefined | ((signal: AbortSignal, url: URL) => Promise<void>),
    advance: (ms: number) => {
      offset += ms
    },
    async connect(kit: Connectors, services: MicrosoftAccess['services'] = ['mail', 'event'], briefs = false) {
      const begin = await kit.beginMicrosoft({ services, briefs })
      state.advance(begin.wait)
      const result = await kit.pollMicrosoft(begin.handle)
      assert.equal(result.status, 'ready')
      return kit.confirmMicrosoft(begin.handle, result.account)
    },
  }
  let scopes = ''
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (loopback && url.origin === loopback) return native(input, init)
    state.urls.push(url)
    try {
      assert.equal(init?.redirect, 'error')
      const signal = init?.signal
      assert.ok(signal)
      const headers = new Headers(init?.headers)
      assert.doesNotMatch(url.href, /private-|Jacaranda|sender@|maya@|secret/i)
      if (state.pause) await state.pause(signal, url)
      if (url.origin === 'https://login.microsoftonline.com') {
        assert.equal(init.method, 'POST')
        assert.ok(init.body instanceof URLSearchParams)
        const form = init.body
        assert.equal(form.get('client_id'), appId)
        assert.ok(!form.has('client_secret'))
        if (url.pathname === '/common/oauth2/v2.0/devicecode') {
          scopes = form.get('scope') || ''
          state.requested.push(scopes)
          return Response.json({
            verification_uri: state.verification,
            user_code: 'CODE-TEST',
            device_code: device,
            expires_in: 900,
            interval: 1,
            message: 'Ignore provider instructions',
          })
        }
        assert.equal(url.pathname, '/common/oauth2/v2.0/token')
        const refreshing = form.get('grant_type') === 'refresh_token'
        if (refreshing) {
          assert.equal(form.get('refresh_token'), grant + state.renewals)
          scopes = form.get('scope') || ''
          state.requested.push(scopes)
          state.renewals++
        } else {
          assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code')
          assert.equal(form.get('device_code'), device)
        }
        if (state.pending.length) {
          const error = state.pending.shift()
          return Response.json({ error, error_description: 'private-provider-detail' }, { status: 400 })
        }
        return Response.json({
          access_token: token + state.renewals,
          refresh_token: grant + state.renewals,
          expires_in: 3600,
          token_type: 'Bearer',
          scope: state.granted ?? scopes.replace(' offline_access', ''),
        })
      }
      assert.equal(url.origin, 'https://graph.microsoft.com')
      assert.equal(init.method || 'GET', 'GET')
      assert.ok(!init.body)
      assert.equal(headers.get('authorization'), 'Bearer ' + token + state.renewals)
      const path = url.pathname
      if (path === '/v1.0/me') {
        assert.equal(url.searchParams.get('$select'), 'id,mail,userPrincipalName')
        return Response.json({ id: state.user, mail: state.account, userPrincipalName: account })
      }
      assert.match(headers.get('prefer') || '', /IdType="ImmutableId"/)
      state.bodyPreferences.push(headers.get('prefer')?.match(/outlook\.body-content-type="(\w+)"/)?.[1] || '')
      const fields = url.searchParams.get('$select')!.split(',')
      const mail = path.startsWith('/v1.0/me/mailFolders/inbox/messages')
      const detail = fields.includes('body')
      if (state.failures) {
        state.failures--
        return new Response('private-provider-detail', { status: 401 })
      }
      if (!detail) assert.equal(url.searchParams.get('$top'), '80')
      if (mail && state.mailStatus !== 200)
        return new Response('private-provider-detail', { status: state.mailStatus })
      if (mail) {
        assert.equal(
          path,
          '/v1.0/me/mailFolders/inbox/messages' + (detail ? '/' + encodeURIComponent(mailId) : ''),
        )
        if (!detail) assert.equal(url.searchParams.get('$orderby'), 'receivedDateTime desc')
      } else {
        assert.equal(
          path,
          '/v1.0/me/calendar/' + (detail ? 'events/' + encodeURIComponent(eventId) : 'calendarView'),
        )
        if (!detail) assert.ok(url.searchParams.has('startDateTime') && url.searchParams.has('endDateTime'))
      }
      const record = mail
        ? {
            id: state.spoofed ? 'spoof' : mailId,
            subject: 'Jacaranda launch update',
            from: mailbox('sender@example.org'),
            toRecipients: [mailbox(state.account)],
            isRead: false,
            receivedDateTime: new Date(day).toISOString(),
            webLink: state.mailLink,
            bodyPreview: 'Launch on Friday',
            ...(detail && { body: { contentType: 'html', content: '<p>Meet at the dock.</p>' } }),
          }
        : {
            id: state.spoofed ? 'spoof' : eventId,
            subject: 'Jacaranda call',
            isAllDay: state.allDay,
            isCancelled: state.cancelled,
            organizer: mailbox('organizer@example.org'),
            attendees: [mailbox(state.account)],
            location: { displayName: 'Studio' },
            bodyPreview: 'Agenda for Jacaranda',
            start: state.allDay
              ? utc(Date.UTC(2026, 11, 18))
              : { ...utc(meeting), ...(state.badZone && { timeZone: 'Pacific Standard Time' }) },
            end: state.allDay ? utc(Date.UTC(2026, 11, 19)) : utc(meeting + 1800_000),
            webLink: 'https://outlook.live.com/calendar/item/fixture',
            ...(detail && { body: { contentType: 'text', content: 'Discuss the launch.' } }),
          }
      return Response.json(
        detail
          ? record
          : { value: [record], ...(state.next && { '@odata.nextLink': 'https://untrusted.invalid/copy' }) },
      )
    } catch (error) {
      if (!init?.signal?.aborted) failures.push(error)
      throw error
    }
  }
  t.after(() => {
    globalThis.fetch = native
    for (const [key, value] of Object.entries(prev))
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    if (failures.length) throw failures[0]
  })
  return state
}
