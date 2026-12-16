import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listen } from '../server/app.ts'
import { ConnectionStore } from '../server/connectors/storage.ts'
import { workCallback, workServices, type Connector, type WorkSignIn } from '../shared/connectors.ts'
import { appFixture } from './harness.ts'
import { authorize, hidden, workOAuthFixture } from './work-oauth-fixture.ts'

for (const service of workServices) {
  test(
    service + ' OAuth uses a provider-bound callback, an independent picker and encrypted rotating credentials',
    async (t) => {
      const {
        worker: { kit },
        store,
        dir,
      } = await appFixture(t)
      const provider = workOAuthFixture(t, service)
      assert.deepEqual(kit.options().workOAuth, [service])
      assert.doesNotMatch(JSON.stringify(kit.options()), hidden)
      const start = provider.begin(kit)
      assert.equal(provider.calls.length, 0)
      const { url } = provider
      const params = url.searchParams
      const state = params.get('state')!
      assert.equal(url.origin + url.pathname, authorize[service])
      assert.equal(params.get('redirect_uri'), workCallback(service, 4417))
      assert.equal(params.get('client_id'), provider.clientId)
      assert.match(state, /^[A-Za-z0-9_-]{43}$/)
      assert.notEqual(state, start.handle)
      assert.doesNotMatch(start.url, /secret|token|verifier|chat%3Awrite|repo%3A/)
      if (service !== 'notion') {
        assert.equal(params.get('code_challenge_method'), 'S256')
        assert.match(params.get('code_challenge')!, /^[A-Za-z0-9_-]{43}$/)
      }
      switch (service) {
        case 'slack':
          assert.equal(params.get('user_scope'), 'channels:read,channels:history')
          assert.equal(params.has('scope'), false)
          break
        case 'github':
          assert.equal(params.get('scope'), 'offline_access')
          break
        case 'notion':
          assert.equal(params.get('owner'), 'user')
          assert.equal(params.get('scope'), null)
          break
        case 'calendly':
          assert.equal(params.get('scope'), 'users:read scheduled_events:read')
          break
        case 'hubspot':
          assert.equal(params.get('scope'), 'oauth crm.objects.companies.read')
          break
      }
      await assert.rejects(kit.finishWorkOAuth(service, start.handle, provider.code, false), /cancelled/)
      await assert.rejects(
        kit.finishWorkOAuth(service === 'slack' ? 'github' : 'slack', state, provider.code, false),
        /cancelled/,
      )
      await assert.rejects(kit.pollWorkOAuth(state), /cancelled/)
      assert.deepEqual(await kit.pollWorkOAuth(start.handle), { status: 'waiting' })
      assert.equal(provider.calls.length, 0)
      const ready = await provider.finish(kit, start)
      assert.equal(ready.choices.length, 1)
      assert.equal(ready.more, false)
      assert.equal(ready.truncated, false)
      assert.doesNotMatch(JSON.stringify(ready), hidden)
      assert.equal(
        kit.list().some((c) => c.work),
        false,
      )
      const previous = provider.calls.length
      await assert.rejects(kit.finishWorkOAuth(service, state, provider.code, false), /cancelled/)
      await assert.rejects(kit.confirmWorkOAuth(start.handle, 'not-in-picker', true), /Choose an item/)
      assert.equal(provider.calls.length, previous)
      const choice = ready.choices[0].id
      const connection = await kit.confirmWorkOAuth(start.handle, choice, false)
      assert.deepEqual(connection.actions, [])
      assert.equal(connection.kind, service)
      assert.equal(connection.work?.briefs, false)
      await assert.rejects(kit.confirmWorkOAuth(start.handle, choice, true), /cancelled/)
      const stored = new ConnectionStore(store.db, dir)
      const old = stored.secret(connection, service)
      assert.ok(old.oauth?.refreshToken)
      assert.ok(old.token)
      assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM opendawn_connector').all()), hidden)
      const options = { connectorId: connection.id }
      const before = provider.calls.length
      assert.deepEqual((await kit.recent({ ...options, background: true })).items, [])
      assert.equal(provider.calls.length, before)
      const enabled = kit.workBriefs(connection.id, true)
      const result = await kit.recent({ ...options, background: true })
      assert.deepEqual(result.errors, [])
      assert.equal(result.items.length, 1)
      const item = await kit.detail(result.items[0].id)
      assert.match(item.title, /Quokka/)
      assert.doesNotMatch(JSON.stringify({ item, list: kit.list() }), hidden)
      if (service === 'notion') {
        let reject = true
        provider.override = (url) => {
          if (reject && url.pathname.includes('/pages/')) {
            reject = false
            return Response.json({ message: 'private-body' }, { status: 401 })
          }
        }
      } else {
        const secret = stored.secret(enabled, service)
        secret.oauth!.expires = Date.now() - 1
        stored.updateSecret(enabled, secret)
      }
      const updated = await kit.detail(item.id)
      assert.equal(updated.title, item.title)
      assert.equal(provider.refreshes, 1)
      const fresh = stored.secret(enabled, service)
      assert.notEqual(old.token, fresh.token)
      assert.notEqual(old.oauth.refreshToken, fresh.oauth?.refreshToken)
      assert.doesNotMatch(JSON.stringify(store.db.prepare('SELECT * FROM opendawn_connector').all()), hidden)
      process.env[provider.base + '_CLIENT_ID'] = 'changed-client'
      const count = provider.calls.length
      await assert.rejects(kit.detail(item.id), /registration changed/)
      assert.equal(provider.calls.length, count)
      kit.disconnect(connection.id)
      await assert.rejects(kit.detail(item.id), /no longer available/)
    },
  )
}

test('only configured clients are shown, access is scoped and production redirects must use HTTPS', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'hubspot')
  assert.throws(() => kit.beginWorkOAuth('hubspot', 'public', false, 4417), /record type/)
  assert.throws(() => kit.beginWorkOAuth('hubspot', 'company', true, 4417), /Only Slack/)
  assert.throws(() => kit.beginWorkOAuth('slack', 'private', false, 4417), /OAuth app credentials/)
  assert.throws(() => kit.beginWorkOAuth('hubspot', 'company', false, 0), /local callback/)
  delete process.env.OPENDAWN_HUBSPOT_CLIENT_SECRET
  assert.deepEqual(kit.options().workOAuth, [])
  process.env.OPENDAWN_HUBSPOT_CLIENT_SECRET = provider.secret
  for (const url of [
    'http://remote.example.org/path',
    'https://me@example.org/',
    'https://example.org/?a',
    'https://example.org/#x',
  ]) {
    process.env.OPENDAWN_HUBSPOT_REDIRECT_URI = url
    assert.deepEqual(kit.options().workOAuth, [])
    assert.throws(() => provider.begin(kit), /HTTPS/)
  }
  process.env.OPENDAWN_HUBSPOT_REDIRECT_URI = 'https://auth.example.org/return/hubspot'
  provider.access = 'deal'
  const attempt = provider.begin(kit)
  assert.equal(provider.url.searchParams.get('redirect_uri'), process.env.OPENDAWN_HUBSPOT_REDIRECT_URI)
  assert.equal(provider.url.searchParams.get('scope'), 'oauth crm.objects.deals.read')
  const ready = await provider.finish(kit, attempt)
  const deal = await kit.confirmWorkOAuth(attempt.handle, ready.choices[0].id, false)
  assert.match(deal.work!.target, /Deal #123 · Account 1234/)
  const count = provider.calls.length
  await kit.search('', { connectorId: deal.id, hubspotType: 'company' })
  assert.equal(provider.calls.length, count)
})

test('a Slack user can page through memberships without exposing or following provider cursors', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  provider.access = 'private'
  provider.override = (url) => {
    if (!url.pathname.endsWith('users.conversations')) return
    if (!url.searchParams.has('cursor'))
      return Response.json({
        ok: true,
        channels: [],
        response_metadata: { next_cursor: 'private-cursor' },
      })
    assert.equal(url.searchParams.get('cursor'), 'private-cursor')
  }
  const start = provider.begin(kit)
  assert.equal(provider.url.searchParams.get('user_scope'), 'groups:read,groups:history')
  const result = await provider.finish(kit, start)
  assert.equal(result.more, true)
  assert.deepEqual(result.choices, [])
  assert.doesNotMatch(JSON.stringify(result), hidden)
  const more = await kit.pollWorkOAuth(start.handle, 'more')
  assert.equal(more.status, 'ready')
  assert.deepEqual(more.choices, [{ id: 'C0319TEST', label: '#project' }])
  assert.equal(more.more, false)
  await assert.rejects(kit.confirmWorkOAuth(start.handle, 'D0001234', false), /Choose an item/)
  const connected = await kit.confirmWorkOAuth(start.handle, 'C0319TEST', false)
  provider.access = 'public'
  const invalid = await kit.search('', { connectorId: connected.id })
  assert.match(invalid.errors[0].message, /visibility changed/)
  assert.equal(
    provider.calls.some((url) => url.pathname.includes('history')),
    false,
  )
})

test('the picker signals partial final pages, rejects hidden choices and starts fresh on reload', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  provider.override = (url) => {
    if (!url.pathname.endsWith('users.conversations')) return
    const page = Number(url.searchParams.get('cursor') || 0)
    const channels = Array.from({ length: 99 }, (_, index) => ({
      id: 'C' + String(index + page * 99).padStart(8, '0'),
      name: 'project-' + (index + page * 99),
      is_private: false,
      is_channel: true,
    }))
    return Response.json({
      ok: true,
      channels,
      response_metadata: { next_cursor: page < 10 ? String(page + 1) : '' },
    })
  }
  const attempt = provider.begin(kit)
  let page = await provider.finish(kit, attempt)
  for (let i = 0; i < 10; i++) {
    assert.ok(page.more)
    const next = await kit.pollWorkOAuth(attempt.handle, 'more')
    assert.equal(next.status, 'ready')
    page = next
  }
  assert.equal(page.choices.length, 1000)
  assert.equal(page.more, false)
  assert.equal(page.truncated, true)
  await assert.rejects(kit.confirmWorkOAuth(attempt.handle, 'C00001000', false), /Choose an item/)
  provider.override = undefined
  const fresh = await kit.pollWorkOAuth(attempt.handle, 'reload')
  assert.equal(fresh.status, 'ready')
  assert.equal(fresh.truncated, false)
  assert.equal(fresh.choices.length, 1)
  await assert.rejects(kit.confirmWorkOAuth(attempt.handle, page.choices[0].id, false), /Choose an item/)
})

test('Slack user tokens without rotation read normally and a revoked token requests reconnection', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  provider.data = (data) => ({
    ok: true,
    authed_user: { ...(data.authed_user as object), refresh_token: undefined, expires_in: undefined },
  })
  const channel = await provider.connect(kit)
  const result = await kit.recent({ connectorId: channel.id })
  assert.equal(result.items.length, 1)
  provider.override = () => Response.json({ ok: false, error: 'token_revoked' })
  await assert.rejects(kit.detail(result.items[0].id), /Reconnect Slack/)
  assert.equal(provider.refreshes, 0)
  assert.equal(provider.calls.filter((url) => url.pathname.endsWith('oauth.v2.access')).length, 1)
})

test('wrong scopes, credential types and untrusted service errors fail closed', async (t) => {
  for (const service of ['slack', 'github', 'hubspot', 'calendly'] as const) {
    await t.test(service, async (t) => {
      const {
        worker: { kit },
      } = await appFixture(t)
      const provider = workOAuthFixture(t, service)
      for (const scope of ['write', 'channels:read,channels:history,chat:write', 'default']) {
        provider.granted = scope
        const attempt = provider.begin(kit)
        await assert.rejects(provider.finish(kit, attempt), /permissions/)
        await assert.rejects(kit.pollWorkOAuth(attempt.handle), /permissions/)
      }
      provider.granted = undefined
      provider.data = () => ({ ok: false, error: 'private-body', access_token: 'synthetic-access' })
      const failed = provider.begin(kit)
      await assert.rejects(provider.finish(kit, failed), /declined/)
      await assert.rejects(kit.pollWorkOAuth(failed.handle), /declined/)
      assert.ok(!kit.list().some((c) => c.work))
    })
  }
})

test('GitHub rejects overprivileged installations and repository replacement between selection and confirmation', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'github')
  provider.permissions.contents = 'write'
  await assert.rejects(provider.connect(kit), /GitHub App with only read/)
  delete provider.permissions.contents
  const attempt = provider.begin(kit)
  const ready = await provider.finish(kit, attempt)
  provider.repoId++
  await assert.rejects(
    kit.confirmWorkOAuth(attempt.handle, ready.choices[0].id, false),
    /selected repository changed/,
  )
  assert.ok(!provider.calls.some((u) => u.pathname.endsWith('/issues')))
})

test('cancellation, expiry, refusal, reset and shutdown invalidate sign-ins without persisting access', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  const first = provider.begin(kit)
  kit.cancelWorkOAuth(first.handle)
  await assert.rejects(provider.finish(kit, first), /cancelled/)
  const refused = provider.begin(kit)
  await assert.rejects(
    kit.finishWorkOAuth('slack', provider.url.searchParams.get('state')!, 'private-body', true),
    /declined/,
  )
  await assert.rejects(kit.pollWorkOAuth(refused.handle), /declined/)
  const expired = provider.begin(kit)
  const now = t.mock.method(Date, 'now', () => expired.expiresAt + 1)
  await assert.rejects(provider.finish(kit, expired), /expired/)
  now.mock.restore()
  assert.equal(provider.calls.length, 0)
  const attempt = provider.begin(kit)
  const waiting = Promise.withResolvers<void>()
  provider.override = (_url, init) =>
    new Promise((_, reject) => {
      waiting.resolve()
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    })
  const exchanging = provider.finish(kit, attempt)
  await waiting.promise
  await assert.rejects(
    kit.finishWorkOAuth('slack', provider.url.searchParams.get('state')!, provider.code, false),
    /cancelled/,
  )
  assert.equal(provider.calls.length, 1)
  kit.cancelWorkOAuth(attempt.handle)
  await assert.rejects(exchanging, /cancelled/)
  provider.override = undefined
  const late = provider.begin(kit)
  const ready = await provider.finish(kit, late)
  store.atomic(() => kit.resetStorage())
  kit.finishReset()
  await assert.rejects(kit.confirmWorkOAuth(late.handle, ready.choices[0].id, false), /cancelled/)
  const closing = provider.begin(kit)
  kit.closeWork()
  await assert.rejects(kit.pollWorkOAuth(closing.handle), /cancelled/)
  assert.throws(() => provider.begin(kit), /workspace is closing/)
  assert.ok(!kit.list().some((c) => c.work))
})

test('cancelling during confirmation prevents a late provider response from creating a connection', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  const attempt = provider.begin(kit)
  const ready = await provider.finish(kit, attempt)
  const waiting = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  provider.override = async (url) => {
    if (url.pathname.endsWith('conversations.info')) {
      waiting.resolve()
      await release.promise
    }
  }
  const choice = ready.choices[0].id
  const confirming = kit.confirmWorkOAuth(attempt.handle, choice, true)
  await waiting.promise
  await assert.rejects(kit.confirmWorkOAuth(attempt.handle, choice, true), /Choose an item/)
  kit.cancelWorkOAuth(attempt.handle)
  release.resolve()
  await assert.rejects(confirming, /cancelled/)
  assert.ok(!kit.list().some((c) => c.work))
})

test('Slack rejects bot credentials, renamed selections and unverified membership before reading history', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  provider.data = (data) => ({ ...data, bot_user_id: 'B123', token_type: 'bot' })
  await assert.rejects(provider.connect(kit), /only the requested user scopes/)
  assert.equal(provider.calls.length, 1)
  provider.data = undefined
  const attempt = provider.begin(kit)
  const ready = await provider.finish(kit, attempt)
  provider.channelName = 'another-name'
  const choice = ready.choices[0].id
  await assert.rejects(kit.confirmWorkOAuth(attempt.handle, choice, false), /name changed/)
  await kit.pollWorkOAuth(attempt.handle, 'reload')
  const connected = await kit.confirmWorkOAuth(attempt.handle, choice, false)
  provider.member = undefined
  provider.override = (url) => {
    if (url.pathname.endsWith('users.conversations')) return Response.json({ ok: true, channels: [] })
  }
  const result = await kit.recent({ connectorId: connected.id })
  assert.match(result.errors[0].message, /verify your Slack channel membership/)
  assert.ok(!provider.calls.some((url) => url.pathname.endsWith('history')))
})

test('Calendly also supports confidential clients, rotating credentials and a fixed HTTPS callback', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'calendly')
  process.env.OPENDAWN_CALENDLY_CLIENT_SECRET = provider.secret
  process.env.OPENDAWN_CALENDLY_REDIRECT_URI = 'https://auth.example.org/return/calendly'
  provider.expires = 10
  const connection = await provider.connect(kit)
  assert.equal(provider.url.searchParams.get('redirect_uri'), process.env.OPENDAWN_CALENDLY_REDIRECT_URI)
  assert.doesNotMatch(provider.url.href, hidden)
  assert.equal((await kit.recent({ connectorId: connection.id })).items.length, 1)
  assert.equal(provider.refreshes, 1)
})

test('expired refresh credentials stop the read without contacting the provider', async (t) => {
  const {
    worker: { kit },
    store,
    dir,
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'github')
  const connection = await provider.connect(kit)
  const stored = new ConnectionStore(store.db, dir)
  const secret = stored.secret(connection, 'github')
  secret.oauth!.expires = Date.now() - 1
  secret.oauth!.refreshExpires = Date.now() - 1
  stored.updateSecret(connection, secret)
  const before = provider.calls.length
  const result = await kit.recent({ connectorId: connection.id })
  assert.match(result.errors[0].message, /sign-in expired/)
  assert.equal(provider.calls.length, before)
})

test('rotating credentials share one refresh, stop waiting on cancellation and cannot revive a disconnected source', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  provider.expires = 10
  const connection = await provider.connect(kit)
  const options = { connectorId: connection.id }
  const waiting = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  provider.override = async (url) => {
    if (url.pathname.endsWith('oauth.v2.access')) {
      waiting.resolve()
      await release.promise
    }
  }
  const controller = new AbortController()
  const first = kit.recent({ ...options, signal: controller.signal })
  const second = kit.recent(options)
  await waiting.promise
  controller.abort()
  await assert.rejects(first, /aborted/)
  release.resolve()
  assert.equal((await second).items.length, 1)
  assert.equal(provider.refreshes, 1)
  const blocked = Promise.withResolvers<void>()
  provider.override = (_url, init) =>
    new Promise((_, reject) => {
      blocked.resolve()
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
    })
  const reading = kit.recent(options)
  await blocked.promise
  kit.disconnect(connection.id)
  assert.deepEqual((await reading).items, [])
  assert.ok(!kit.list().some((c) => c.work))
})

test('a changed identity during refresh is rejected before reading channel data', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  provider.expires = 10
  const connection = await provider.connect(kit)
  provider.subject = 'UOTHERMEMBER'
  const result = await kit.recent({ connectorId: connection.id })
  assert.match(result.errors[0].message, /signed-in account changed/)
  assert.ok(!provider.calls.some((url) => url.pathname.endsWith('history')))
})

test('only GET callbacks accept cross-site navigation and the API never reflects credentials or provider payloads', async (t) => {
  const { server } = await appFixture(t)
  const local = await listen(server)
  const provider = workOAuthFixture(t, 'slack', local)
  const api = local + '/api/connectors/work/oauth/'
  const post = (path: string, data: unknown, origin = local) =>
    fetch(api + path, {
      method: 'POST',
      body: JSON.stringify(data),
      headers: { 'Content-Type': 'application/json', 'X-OpenDawn': '1', Origin: origin },
    })
  const input = { service: 'slack', access: 'public' }
  assert.equal((await post('start', input, 'https://slack.com')).status, 403)
  assert.equal((await post('start', { ...input, token: 'synthetic-access' })).status, 400)
  const start = (await (await post('start', input)).json()) as WorkSignIn
  provider.url = new URL(start.url)
  const state = provider.url.searchParams.get('state')!
  const path = '/api/connectors/work/slack/callback'
  const headers = { 'sec-fetch-site': 'cross-site', Origin: 'https://slack.com' }
  const callback = local + path + '?state=' + state + '&code=' + provider.code
  assert.equal((await fetch(local + '/api/state', { headers })).status, 403)
  assert.equal((await fetch(local + '/api/connectors/work/unknown/callback', { headers })).status, 403)
  assert.equal((await fetch(callback, { headers, method: 'POST' })).status, 403)
  assert.equal(
    (await fetch(callback, { headers: { ...headers, 'x-forwarded-host': 'evil.invalid' } })).status,
    403,
  )
  const result = await fetch(callback, { headers, redirect: 'manual' })
  assert.equal(result.status, 303)
  assert.equal(result.headers.get('location'), path)
  assert.equal(result.headers.get('cache-control'), 'no-store')
  assert.equal(result.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(result.headers.get('x-opendawn-workspace'), null)
  assert.doesNotMatch(await result.text(), hidden)
  const request = { handle: start.handle }
  const status = await (await post('poll', request)).json()
  assert.doesNotMatch(JSON.stringify(status), hidden)
  const confirm = { ...request, choice: status.choices[0].id }
  assert.equal((await post('confirm', { ...confirm, send: true })).status, 400)
  const saved = (await (await post('confirm', confirm)).json()) as Connector
  assert.deepEqual(saved.actions, [])
  assert.equal(saved.work?.briefs, false)
  assert.doesNotMatch(JSON.stringify(saved), hidden)
  assert.doesNotMatch(await (await fetch(local + '/api/state')).text(), hidden)
  assert.doesNotMatch(await (await fetch(local + '/api/export')).text(), hidden)
})
