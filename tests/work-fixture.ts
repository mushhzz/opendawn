import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { WorkInput } from '../shared/connectors.ts'

const repo = 'weekend/quokka'
const repoUrl = 'https://api.github.com/repos/' + repo
const channel = 'C01234ABCDE'
const uuid = '7145d950-674e-4cf9-8f6c-ade1ab3ebe19'
const page = uuid.replaceAll('-', '')
export const github: WorkInput = {
  service: 'github',
  target: 'https://github.com/Weekend/Quokka/',
  token: 'github_pat_' + 'fixtureonly0123456789',
  briefs: false,
}
export const slack: WorkInput = {
  service: 'slack',
  target: channel,
  token: 'xoxb-' + 'fictional1234567',
  briefs: false,
}
export const notion: WorkInput = {
  service: 'notion',
  target: 'https://www.notion.so/sample/Quokka-' + page + '?pvs=4#secret',
  token: 'ntn_' + 'fixtureonly12345',
  briefs: false,
}

export const hubspot: WorkInput = {
  service: 'hubspot',
  target: 'https://app-eu1.hubspot.com/contacts/2048/record/0-2/456?from=secret#notes',
  token: 'pat-eu1-' + 'fixtureonly0123456789',
  briefs: false,
}
export const deal: WorkInput = { ...hubspot, target: 'https://app.hubspot.com/contacts/2048/record/0-3/471' }
export const calendly: WorkInput = {
  service: 'calendly',
  target: 'host@example.com',
  token: 'fixtureonly_calendly_personal_access_0123456789',
  briefs: false,
}
const host = 'https://api.calendly.com/users/HOST000000000001'
const event = 'https://api.calendly.com/scheduled_events/BOOK000000000001'

/** Every non-loopback request is intercepted. Fail the test even when the feature itself catches an assertion. */
export function workFixture(t: TestContext, allowed?: string) {
  const native = globalThis.fetch
  const failures: unknown[] = []
  const calls: URL[] = []
  const date = new Date(Date.now() - 10 * 60_000).toISOString()
  const ts = String(Math.floor(Date.parse(date) / 1000)) + '.000015'
  const state = {
    calls,
    date,
    ts,
    page,
    repoId: 201,
    issueId: 42,
    owner: repo,
    public: false,
    pages: false,
    slackChannel: channel,
    slackOrigin: 'https://fixture.slack.com/',
    slackError: '',
    slackDM: false,
    slackMember: true,
    slackMoved: false,
    notionParent: uuid,
    notionDate: date,
    notionDeleted: false,
    hubDate: date,
    hubPortal: '2048',
    hubId: '',
    hubLink: '',
    hubArchived: false,
    host,
    ownerEmail: calendly.target,
    calendarStatus: 200,
    dateOfEvent: new Date(Date.now() + 45 * 60_000).toISOString(),
    bookedBy: host,
    bookingId: event,
    active: true,
    tooMany: false,
    more: false,
    status: 200,
    oversize: false,
    pause: undefined as undefined | ((signal: AbortSignal) => Promise<void>),
  }
  function issue(number: number) {
    return {
      id: state.issueId + number,
      number,
      repository_url: repoUrl,
      html_url: 'https://untrusted.invalid/secret',
      updated_at: date,
      state: number === 18 ? 'open' : 'closed',
      title: number === 18 ? 'Quokka follow-up' : 'Facilitate the walkthrough',
      body: number === 18 ? 'Please review the proposed Jacaranda fix.' : 'Archived release notes',
      user: { login: 'quokka-keeper' },
      labels: [{ name: 'launch' }],
      ...(number === 18 && { pull_request: { url: 'https://ignored.invalid/pull/18' } }),
    }
  }
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (allowed && url.origin === allowed) return native(input, init)
    calls.push(url)
    try {
      assert.equal(init?.redirect, 'error')
      const headers = new Headers(init?.headers)
      assert.ok(init?.signal)
      assert.equal(init.method || 'GET', url.pathname === '/api/auth.test' ? 'POST' : 'GET')
      assert.ok(!init.body)
      assert.doesNotMatch(url.href, /fixtureonly|fictional|secret|Jacaranda/i)
      if (state.pause) await state.pause(init.signal)
      if (state.status !== 200) return new Response('private provider detail', { status: state.status })
      if (state.oversize) return new Response(' '.repeat(5 * 1024 * 1024 + 1))
      if (url.origin === 'https://api.hubapi.com') {
        assert.equal(headers.get('authorization'), 'Bearer ' + hubspot.token)
        const company = url.pathname === '/crm/objects/2026-09/companies/456'
        if (!company) assert.equal(url.pathname, '/crm/objects/2026-09/deals/471')
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          archived: 'false',
          properties: company ? 'name,domain,industry,city,country' : 'dealname,dealstage,pipeline,closedate',
        })
        const id = company ? '456' : '471'
        return Response.json({
          id: state.hubId || id,
          updatedAt: state.hubDate,
          archived: state.hubArchived,
          url:
            state.hubLink ||
            'https://app-eu1.hubspot.com/contacts/' +
              state.hubPortal +
              '/record/' +
              (company ? '0-2' : '0-3') +
              '/' +
              id +
              '?never=secret',
          properties: {
            ...(company
              ? {
                  name: 'Jacaranda Studio',
                  domain: 'jacaranda.example.org',
                  industry: 'Design',
                  city: 'Melbourne',
                  country: 'Australia',
                }
              : {
                  dealname: 'Jacaranda renewal',
                  dealstage: 'qualifiedtobuy',
                  pipeline: 'default',
                  closedate: '2027-01-21',
                }),
            amount: 'secret amount',
            description: 'hidden notes',
            phone: 'hidden mobile',
          },
          associations: { contacts: 'private contacts' },
        })
      }
      if (url.origin === 'https://api.calendly.com') {
        assert.equal(headers.get('authorization'), 'Bearer ' + calendly.token)
        assert.doesNotMatch(url.href, /host%40|guest|[?&]organization=|[?&]group=|notes/i)
        if (url.pathname === '/users/me') {
          assert.equal(url.search, '')
          return Response.json({
            resource: {
              uri: state.host,
              email: state.ownerEmail,
              name: 'Jamie Fixture',
              scheduling_url: 'https://private.invalid/token',
            },
          })
        }
        if (state.calendarStatus !== 200)
          return new Response('secret scheduling details', { status: state.calendarStatus })
        const row = {
          uri: state.bookingId,
          name: 'Jacaranda Studio planning',
          status: state.active ? 'active' : 'canceled',
          start_time: state.dateOfEvent,
          end_time: new Date(Date.parse(state.dateOfEvent) + 45 * 60_000).toISOString(),
          invitees_counter: { active: 2 },
          event_memberships: [{ user: state.bookedBy, user_email: 'private@example.com' }],
          meeting_notes_plain: 'hidden notes',
          meeting_notes_html: '<a>hidden code</a>',
          event_guests: [{ email: 'private@example.com' }],
          location: { join_url: 'https://untrusted.invalid/token' },
          calendar_event: { external_id: 'private appointment' },
        }
        if (url.pathname === '/scheduled_events') {
          const q = url.searchParams
          assert.equal(q.get('user'), host)
          assert.equal(q.get('status'), 'active')
          assert.equal(q.get('sort'), 'start_time:asc')
          assert.ok(['1', '100'].includes(q.get('count')!))
          assert.ok(Date.parse(q.get('min_start_time')!) < Date.parse(q.get('max_start_time')!))
          assert.deepEqual([...q.keys()].sort(), [
            'count',
            'max_start_time',
            'min_start_time',
            'sort',
            'status',
            'user',
          ])
          return Response.json({
            collection: q.get('count') === '1' ? [] : state.tooMany ? Array(101).fill(row) : [row],
            pagination: { next_page: state.more ? 'https://evil.invalid?token=secret' : null },
          })
        }
        assert.equal(url.href, event)
        return Response.json({ resource: row })
      }
      if (url.origin === 'https://api.github.com') {
        assert.equal(headers.get('authorization'), state.public ? null : 'Bearer ' + github.token)
        assert.equal(headers.get('x-github-api-version'), '2026-03-10')
        const path = (url.origin + url.pathname).toLowerCase()
        if (path === repoUrl) return Response.json({ full_name: state.owner, id: state.repoId })
        if (path === repoUrl + '/issues') {
          if (url.searchParams.get('per_page') === '1') return Response.json([issue(18)])
          assert.equal(url.searchParams.get('sort'), 'updated')
          assert.equal(url.searchParams.get('state'), 'all')
          if (!state.pages) return Response.json([issue(18), issue(12)])
          return Response.json(url.searchParams.get('page') === '1' ? [issue(12)] : [issue(18)], {
            headers: { link: '<https://ignored.invalid/>; rel="next"' },
          })
        }
        if (path === repoUrl + '/issues/18') return Response.json(issue(18))
        if (path === repoUrl + '/issues/12') return Response.json(issue(12))
        if (path === repoUrl + '/issues/1') return new Response('missing', { status: 404 })
      }
      if (url.origin === 'https://slack.com') {
        assert.equal(headers.get('authorization'), 'Bearer ' + slack.token)
        if (state.slackError) return Response.json({ ok: false, error: state.slackError })
        if (url.pathname === '/api/auth.test')
          return Response.json({ ok: true, url: state.slackOrigin, team_id: 'T012345', bot_id: 'B01234' })
        assert.equal(url.searchParams.get('channel'), channel)
        if (url.pathname === '/api/conversations.info')
          return Response.json({
            ok: true,
            channel: {
              id: state.slackChannel,
              name: 'preflight',
              is_channel: true,
              is_mpim: state.slackDM,
              is_member: state.slackMember,
            },
          })
        if (url.pathname === '/api/conversations.history') {
          const detail = url.searchParams.get('limit') === '1'
          const msg = {
            type: 'message',
            user: 'U00015',
            ts: state.slackMoved ? '1200000000.123456' : ts,
            text: 'Please review the Jacaranda release <@U0030> &amp; <https://ignored.invalid/a?secret|open checklist>.',
            files: [{ url: 'https://sensitive.invalid/' }],
          }
          return Response.json({
            ok: true,
            has_more: state.pages && !detail,
            messages: detail
              ? [msg]
              : [
                  msg,
                  { type: 'message', text: 'Private removed text', hidden: true, ts },
                  { type: 'message', text: 'Deleted', subtype: 'message_deleted', ts },
                ],
            response_metadata: { next_cursor: state.pages ? 'truncated' : '' },
          })
        }
      }
      if (url.origin === 'https://api.notion.com') {
        assert.equal(headers.get('authorization'), 'Bearer ' + notion.token)
        assert.equal(headers.get('notion-version'), '2026-12-01')
        if (url.pathname === '/v1/pages/' + page)
          return Response.json({
            object: 'page',
            id: uuid,
            last_edited_time: state.notionDate,
            in_trash: state.notionDeleted,
            properties: { title: { type: 'title', title: [{ plain_text: 'Quokka checklist' }] } },
            url: 'https://untrusted.invalid/page',
          })
        if (url.pathname === '/v1/blocks/' + page + '/children') {
          const parent = { type: 'page_id', page_id: state.notionParent }
          return Response.json({
            object: 'list',
            has_more: false,
            results: [
              { type: 'paragraph', parent, paragraph: { rich_text: [{ plain_text: 'Jacaranda briefing' }] } },
              {
                type: 'to_do',
                parent,
                to_do: { checked: false, rich_text: [{ plain_text: 'Collect approvals by Friday' }] },
              },
              { type: 'child_page', parent, has_children: true, child_page: { title: 'Never share nested text' } },
              { type: 'file', parent, file: { file: { url: 'https://private.invalid/signature' } } },
            ],
          })
        }
      }
      assert.fail('Unexpected outbound provider request')
    } catch (err) {
      if (!init?.signal?.aborted) failures.push(err)
      throw err
    }
  }
  t.after(() => {
    globalThis.fetch = native
    assert.deepEqual(failures, [])
  })
  return state
}
