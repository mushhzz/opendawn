import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mainId } from '../shared/app.ts'
import { decide, prepare, reviewSchema } from '../server/reviews.ts'
import { accessLabel } from '../src/plugins/registry.ts'
import { initialDraft, reviewAction } from '../src/plugins/reviewForm.ts'
import { appFixture } from './harness.ts'
import { hidden, workOAuthFixture } from './work-oauth-fixture.ts'

const message = (connectorId: string, body = 'Review the draft.') => ({
  type: 'send_slack_message' as const,
  connectorId,
  body,
})

test('read-only Slack grants cannot draft posts and chat:write requires explicit consent', async (t) => {
  const {
    worker: { kit },
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  const read = await provider.connect(kit, true)
  assert.deepEqual(read.actions, [])
  assert.match(accessLabel(read), /Read only/)
  assert.equal(provider.url.searchParams.get('user_scope'), 'channels:read,channels:history')
  assert.throws(() => kit.propose(message(read.id)), /unavailable/)
  assert.throws(() => reviewAction(message(read.id), [read], []), /permission/)
  kit.disconnect(read.id)
  provider.send = true
  provider.granted = 'channels:read channels:history'
  await assert.rejects(provider.connect(kit), /different permissions/)
  assert.deepEqual(provider.messages, [])
})

test('a Slack draft requires a fresh signed approval and posts plain text once to the pinned channel', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  provider.send = true
  provider.shared = true
  provider.access = 'private'
  const channel = await provider.connect(kit)
  assert.deepEqual(channel.actions, ['send_slack_message'])
  assert.equal(channel.work?.briefs, false)
  assert.equal(provider.url.searchParams.get('user_scope'), 'groups:read,groups:history,chat:write')
  assert.equal(provider.url.searchParams.has('scope'), false)
  assert.match(accessLabel(channel), /Send with approval/)
  const initial = initialDraft({ type: 'send_slack_message', connector: channel.id }, 'UTC')
  assert.deepEqual(initial, message(channel.id, ''))
  const draft = prepare(store, kit, mainId, undefined, message(channel.id))
  assert.match(draft.preview, /sandbox\.slack\.com · Alex/)
  assert.match(draft.preview, /#project \(C0319TEST\)/)
  assert.match(draft.preview, /Private channel · Shared/)
  assert.deepEqual(provider.messages, [])
  const body = 'Check <this> & that\nhttps://example.org/'
  const edit = reviewAction(message(channel.id, body), [channel], [])
  const latest = prepare(store, kit, mainId, undefined, edit, draft)
  assert.ok(latest.preview.endsWith(body))
  assert.deepEqual(initialDraft({ id: draft.id }, 'UTC', latest.action), edit)
  await assert.rejects(decide(store, kit, draft.id, 'approve', draft.updatedAt), /changed/)
  const signed = store.proposal(latest.id)
  await assert.rejects(
    kit.executeApproved({ ...signed, action: message(channel.id, 'replacement') }, 'changed'),
    /changed/,
  )
  assert.deepEqual(provider.messages, [])
  provider.member = undefined
  const approved = await decide(store, kit, latest.id, 'approve', latest.updatedAt)
  assert.equal(approved.state, 'approved', approved.error)
  assert.doesNotMatch(JSON.stringify(approved), hidden)
  assert.match(approved.result?.url || '', /^https:\/\/sandbox\.slack\.com\/archives\/C0319TEST\/p\d+$/)
  assert.deepEqual(provider.messages, [
    {
      channel: 'C0319TEST',
      text: 'Check &lt;this&gt; &amp; that\nhttps://example.org/',
      mrkdwn: false,
      parse: 'none',
      link_names: false,
      unfurl_links: false,
      unfurl_media: false,
      unfurl_app_links: false,
    },
  ])
  await assert.rejects(decide(store, kit, latest.id, 'approve', latest.updatedAt), /changed/)
  await assert.rejects(kit.executeApproved(signed, 'duplicate'), /already been used/)
  assert.equal(provider.messages.length, 1)
})

test('Slack prevents hidden or redirected payloads, audience changes, changed accounts and nonmember posts', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  provider.send = true
  const channel = await provider.connect(kit)
  assert.throws(() => reviewSchema.parse({ ...message(channel.id), channel: 'D9999999' }))
  for (const body of [' ', 'x'.repeat(4001), 'test\u0000', '\u202espoof', '@channel ping', '<!here>']) {
    assert.throws(() => kit.propose(message(channel.id, body)))
  }
  const create = () => prepare(store, kit, mainId, undefined, message(channel.id))
  const declined = create()
  await decide(store, kit, declined.id, 'decline', declined.updatedAt)
  for (const change of [{ subject: 'U543210' }, { member: false }, { shared: true }, { channelName: 'moved' }]) {
    const ready = create()
    const original = {
      subject: provider.subject,
      member: provider.member,
      shared: provider.shared,
      channelName: provider.channelName,
    }
    Object.assign(provider, change)
    const result = await decide(store, kit, ready.id, 'approve', ready.updatedAt)
    assert.equal(result.state, 'failed')
    assert.match(result.error!, /changed/)
    Object.assign(provider, original)
  }
  const removed = create()
  kit.disconnect(channel.id)
  const after = await decide(store, kit, removed.id, 'approve', removed.updatedAt)
  assert.equal(after.state, 'failed')
  assert.deepEqual(provider.messages, [])
  assert.ok(!provider.calls.some((url) => url.pathname.endsWith('chat.postMessage')))
})

test('a failed or ambiguous Slack response never replays the message or returns untrusted text', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  provider.send = true
  const channel = await provider.connect(kit)
  let calls = 0
  for (const response of [
    Response.json({ ok: false, error: 'private-body' }),
    Response.json({ ok: false, error: 'fatal_error' }),
    Response.json({ ok: true, channel: 'D999999', ts: '123456.123456', private: 'private-field' }),
    Response.json({ message: 'private-field' }, { status: 401 }),
  ]) {
    let attempted = 0
    provider.override = (url) => {
      if (url.pathname === '/api/chat.postMessage') {
        calls++
        attempted++
        return response
      }
    }
    const draft = prepare(store, kit, mainId, undefined, message(channel.id))
    const approved = await decide(store, kit, draft.id, 'approve', draft.updatedAt)
    assert.equal(approved.state, 'failed')
    assert.doesNotMatch(approved.error!, hidden)
    if (calls > 1) assert.match(approved.error!, /Check the Slack channel/)
    assert.equal(attempted, 1)
  }
  assert.equal(calls, 4)
  assert.equal(provider.refreshes, 0)
})

test('a Slack Connect audience change blocks delivery even if the channel remains shared', async (t) => {
  const {
    worker: { kit },
    store,
  } = await appFixture(t)
  const provider = workOAuthFixture(t, 'slack')
  provider.send = true
  provider.shared = true
  provider.teamIds.push('TFIRST')
  const channel = await provider.connect(kit)
  const draft = prepare(store, kit, mainId, undefined, message(channel.id))
  assert.doesNotMatch(JSON.stringify({ channel, draft }), /TFIRST/)
  provider.teamIds = ['T00000', 'TSECOND']
  const result = await decide(store, kit, draft.id, 'approve', draft.updatedAt)
  assert.equal(result.state, 'failed')
  assert.match(result.error!, /changed/)
  assert.deepEqual(provider.messages, [])
})
