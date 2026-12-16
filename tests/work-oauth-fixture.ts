import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { TestContext } from 'node:test'
import type { Connectors } from '../server/connectors/index.ts'
import { workServices, type WorkAccess, type WorkService, type WorkSignIn } from '../shared/connectors.ts'

export const authorize = {
  slack: 'https://slack.com/oauth/v2/authorize',
  github: 'https://github.com/login/oauth/authorize',
  notion: 'https://api.notion.com/v1/oauth/authorize',
  hubspot: 'https://app.hubspot.com/oauth/authorize',
  calendly: 'https://auth.calendly.com/oauth/authorize',
}
const endpoints = {
  slack: 'https://slack.com/api/oauth.v2.access',
  github: 'https://github.com/login/oauth/access_token',
  notion: 'https://api.notion.com/v1/oauth/token',
  hubspot: 'https://api.hubapi.com/oauth/2026-09/token',
  calendly: 'https://auth.calendly.com/oauth/token',
}
export const hidden =
  /synthetic-(?:access|refresh|auth-code|client-secret)|private-field|private-body|private-cursor/
const code = 'synthetic-auth-code'
const page = 'ef6c470a-7123-4f5c-8467-5f2bc109af08'
const host = 'https://api.calendly.com/users/FICTIONAL_USER_01'
const id = 'C0319TEST'
const repo = 'example/quokka'
const issue = 'https://api.github.com/repos/' + repo
const date = new Date().toISOString()
const slackStamp = Math.floor(Date.now() / 1000) + '.000001'

/** Keep operator registrations out of both the manual and OAuth plugin fixtures. */
export function clearWorkRegistrations(t: TestContext) {
  const env = new Map<string, string | undefined>()
  for (const name of workServices)
    for (const key of ['CLIENT_ID', 'CLIENT_SECRET', 'REDIRECT_URI']) {
      const variable = 'OPENDAWN_' + name.toUpperCase() + '_' + key
      env.set(variable, process.env[variable])
      delete process.env[variable]
    }
  t.after(() => {
    for (const [key, value] of env)
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
  })
}

/** No outbound provider request is allowed. Assertions are also checked after sanitized API errors. */
export function workOAuthFixture(t: TestContext, service: WorkService, local?: string) {
  const native = globalThis.fetch
  const base = 'OPENDAWN_' + service.toUpperCase()
  const clientId = service === 'slack' ? '102030.405060' : 'fictional-' + service
  const secret = 'synthetic-client-secret'
  clearWorkRegistrations(t)
  process.env[base + '_CLIENT_ID'] = clientId
  if (!['slack', 'calendly'].includes(service)) process.env[base + '_CLIENT_SECRET'] = secret
  const errors: unknown[] = []
  t.after(() => {
    globalThis.fetch = native
    assert.deepEqual(errors, [])
  })
  const state = {
    access: (service === 'slack' ? 'public' : service === 'hubspot' ? 'company' : undefined) as
      WorkAccess | undefined,
    send: false,
    clientId,
    secret,
    code,
    base,
    url: new URL(authorize[service]),
    calls: [] as URL[],
    messages: [] as Record<string, unknown>[],
    refreshes: 0,
    expires: 3600,
    subject: 'U03456TEST',
    member: true as boolean | undefined,
    shared: false,
    teamIds: ['T00000'],
    channelName: 'project',
    repoId: 119,
    portal: 1234,
    permissions: { metadata: 'read', issues: 'read', pull_requests: 'read' } as Record<string, string>,
    granted: undefined as string | undefined,
    override: undefined as
      undefined | ((url: URL, init: RequestInit) => Promise<Response | undefined> | Response | undefined),
    data: undefined as undefined | ((data: Record<string, unknown>) => Record<string, unknown>),
    begin(kit: Connectors) {
      const attempt = kit.beginWorkOAuth(service, state.access, state.send, 4417)
      state.url = new URL(attempt.url)
      return attempt
    },
    async finish(kit: Connectors, start: WorkSignIn) {
      state.url = new URL(start.url)
      await kit.finishWorkOAuth(service, state.url.searchParams.get('state')!, code, false)
      const result = await kit.pollWorkOAuth(start.handle)
      assert.equal(result.status, 'ready')
      return result
    },
    async connect(kit: Connectors, briefs = false) {
      const start = state.begin(kit)
      const ready = await state.finish(kit, start)
      return kit.confirmWorkOAuth(start.handle, ready.choices[0].id, briefs)
    },
  }

  const token = () => (service === 'github' ? 'ghu_' : '') + 'synthetic-access-' + service + state.refreshes
  const refresh = () => 'synthetic-refresh-' + service + state.refreshes
  function authorizing(init: RequestInit, headers: Headers) {
    assert.equal(init.method, 'POST')
    const form: Record<string, string> =
      service === 'notion' ? JSON.parse(String(init.body)) : Object.fromEntries(init.body as URLSearchParams)
    if (service === 'notion' || (service === 'calendly' && process.env[base + '_CLIENT_SECRET'])) {
      assert.equal(
        headers.get('authorization'),
        'Basic ' + Buffer.from(clientId + ':' + secret).toString('base64'),
      )
      assert.equal(form.client_secret, undefined)
    } else {
      assert.equal(headers.get('authorization'), null)
      assert.equal(form.client_secret, service === 'slack' || service === 'calendly' ? undefined : secret)
    }
    assert.equal(form.client_id, service === 'notion' ? undefined : clientId)
    if (service === 'notion') {
      assert.equal(headers.get('content-type'), 'application/json')
      assert.equal(headers.get('notion-version'), '2026-12-01')
    } else assert.ok(init.body instanceof URLSearchParams)
    if (form.grant_type === 'authorization_code') {
      assert.equal(form.code, code)
      assert.equal(form.redirect_uri, state.url.searchParams.get('redirect_uri'))
      if (service === 'notion') assert.equal(form.code_verifier, undefined)
      else {
        assert.match(form.code_verifier, /^[a-zA-Z0-9_-]{43}$/)
        assert.equal(
          createHash('sha256').update(form.code_verifier).digest('base64url'),
          state.url.searchParams.get('code_challenge'),
        )
      }
    } else {
      assert.equal(form.grant_type, 'refresh_token')
      assert.equal(form.refresh_token, refresh())
      assert.equal(form.code_verifier, undefined)
      assert.equal(form.code, undefined)
      state.refreshes++
    }
    const credentials = {
      token_type: 'bearer',
      access_token: token(),
      refresh_token: refresh(),
      ...(service !== 'notion' && { expires_in: state.expires }),
    }
    let value: Record<string, unknown>
    switch (service) {
      case 'slack': {
        const prefix = state.access === 'private' ? 'groups' : 'channels'
        const user = {
          ...credentials,
          token_type: 'user',
          id: state.subject,
          scope: state.granted ?? prefix + ':read,' + prefix + ':history' + (state.send ? ',chat:write' : ''),
        }
        value = form.grant_type === 'refresh_token' ? { ok: true, ...user } : { ok: true, authed_user: user }
        break
      }
      case 'github':
        value = { ...credentials, scope: state.granted ?? '', refresh_token_expires_in: 15897600 }
        break
      case 'notion':
        value = {
          ...credentials,
          workspace_id: 'e7081c95-4a18-4449-bdf7-b89587a13989',
          workspace_name: 'Sandbox',
          bot_id: 'f51d7a26-dd7d-4b0d-897a-b76046aa770f',
          owner: { user: { email: 'private-field' } },
        }
        break
      case 'hubspot':
        value = {
          ...credentials,
          hub_id: state.portal,
          scopes: state.granted?.split(' ') ?? [
            'oauth',
            'crm.objects.' + (state.access === 'deal' ? 'deals' : 'companies') + '.read',
          ],
        }
        break
      case 'calendly':
        value = { ...credentials, owner: host, scope: state.granted ?? 'scheduled_events:read users:read' }
    }
    return Response.json(state.data ? state.data(value) : value)
  }

  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.origin === local) return native(input, init)
    state.calls.push(url)
    try {
      assert.ok(init?.signal)
      assert.equal(init.redirect, 'error')
      assert.doesNotMatch(url.href, /synthetic-|client_secret|private-body/)
      const headers = new Headers(init.headers)
      const key = url.origin + url.pathname
      if (url.href !== endpoints[service]) assert.equal(headers.get('authorization'), 'Bearer ' + token())
      const override = await state.override?.(url, init)
      if (override) return override
      if (url.href === endpoints[service]) return authorizing(init, headers)
      const post = ['/api/auth.test', '/api/chat.postMessage', '/v1/search'].includes(url.pathname)
      assert.equal(init.method || 'GET', post ? 'POST' : 'GET')
      if (service === 'slack') {
        assert.equal(url.origin, 'https://slack.com')
        const channel = {
          id,
          name: state.channelName,
          is_private: state.access === 'private',
          is_shared: state.shared,
          shared_team_ids: state.teamIds,
          is_channel: true,
          is_mpim: false,
          topic: 'private-field',
        }
        if (key.endsWith('/auth.test'))
          return Response.json({
            ok: true,
            user_id: state.subject,
            user: 'Alex',
            team_id: 'T00000',
            url: 'https://sandbox.slack.com/',
          })
        if (key.endsWith('/users.conversations')) {
          assert.equal(url.searchParams.get('types'), state.access + '_channel')
          assert.equal(url.searchParams.get('exclude_archived'), 'true')
          return Response.json({
            ok: true,
            channels: [
              channel,
              { ...channel, id: 'D0001234', is_im: true },
              { ...channel, id: 'G0001234', is_mpim: true },
              { ...channel, id: 'C0001235', is_archived: true },
              { ...channel, id: 'C0001236', is_private: !channel.is_private },
            ],
          })
        }
        if (key.endsWith('/chat.postMessage')) {
          state.messages.push(JSON.parse(String(init.body)))
          return Response.json({ ok: true, ts: slackStamp, channel: id, message: { text: 'private-field' } })
        }
        assert.equal(url.searchParams.get('channel'), id)
        if (key.endsWith('/conversations.info'))
          return Response.json({ ok: true, channel: { ...channel, is_member: state.member } })
        if (key.endsWith('/conversations.history'))
          return Response.json({ ok: true, messages: [{ type: 'message', ts: slackStamp, text: 'Quokka' }] })
      }
      if (service === 'github') {
        assert.equal(headers.get('x-github-api-version'), '2026-03-10')
        const user = 'https://api.github.com/user'
        if (key === user) return Response.json({ id: 69, login: 'Alex', email: 'private-field' })
        if (key === user + '/installations')
          return Response.json({ total_count: 1, installations: [{ id: 42, permissions: state.permissions }] })
        if (key === user + '/installations/42/repositories')
          return Response.json({
            total_count: 1,
            repositories: [{ id: 119, full_name: repo, description: 'private-field' }],
          })
        if (key === issue) return Response.json({ full_name: repo, id: state.repoId })
        const item = {
          id: 681,
          number: 12,
          repository_url: issue,
          title: 'Quokka',
          state: 'open',
          updated_at: date,
        }
        if (key === issue + '/issues') return Response.json([item])
        if (key === issue + '/issues/12') return Response.json(item)
      }
      if (service === 'notion') {
        assert.equal(headers.get('notion-version'), '2026-12-01')
        const api = 'https://api.notion.com/v1/'
        const metadata = {
          id: page,
          object: 'page',
          last_edited_time: date,
          properties: {
            title: { type: 'title', title: [{ plain_text: 'Quokka' }] },
            secret: 'private-field',
          },
        }
        if (key === api + 'search') {
          assert.deepEqual(JSON.parse(String(init.body)), {
            filter: { property: 'object', value: 'page' },
            page_size: 50,
          })
          return Response.json({ object: 'list', results: [metadata, { ...metadata, object: 'database' }] })
        }
        if (key === api + 'pages/' + page.replaceAll('-', '')) return Response.json(metadata)
        if (key === api + 'blocks/' + page.replaceAll('-', '') + '/children')
          return Response.json({ object: 'list', results: [] })
      }
      if (service === 'hubspot') {
        const company = state.access === 'company'
        const base = 'https://api.hubapi.com/crm/objects/2026-09/' + (company ? 'companies' : 'deals')
        const name = company ? 'name' : 'dealname'
        const row = {
          id: '123',
          archived: false,
          updatedAt: date,
          url: 'https://app.hubspot.com/contacts/1234/record/' + (company ? '0-2' : '0-3') + '/123',
          properties: { [name]: 'Quokka', amount: 'private-field' },
        }
        if (key === base) {
          assert.equal(url.searchParams.get('properties'), name)
          return Response.json({ results: [row, { ...row, id: '456', archived: true }] })
        }
        if (key === base + '/123') return Response.json(row)
      }
      if (service === 'calendly') {
        const api = 'https://api.calendly.com'
        if (key === api + '/users/me')
          return Response.json({
            resource: { email: 'alex@example.com', uri: host, name: 'Alex', timezone: 'private-field' },
          })
        const uri = api + '/scheduled_events/BOOKING_123'
        const event = {
          uri,
          name: 'Quokka',
          status: 'active',
          event_memberships: [{ user: host }],
          start_time: new Date(Date.now() + 3600_000).toISOString(),
          end_time: new Date(Date.now() + 5400_000).toISOString(),
        }
        if (key === api + '/scheduled_events') {
          assert.equal(url.searchParams.get('user'), host)
          return Response.json({ collection: [event], pagination: {} })
        }
        if (key === uri) return Response.json({ resource: event })
      }
      assert.fail('Unexpected provider call ' + key)
    } catch (error) {
      if (!init?.signal?.aborted) errors.push(error)
      throw error
    }
  }
  return state
}
