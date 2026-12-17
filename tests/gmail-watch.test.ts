import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gmail, gmailFixture, sender, threadRow } from './gmail-reply-fixture.ts'

test('a watch follows one signed Gmail message, returns signed rows newest first and only requests metadata', async (t) => {
  const { kit, records, sourceId, account, state, calls, original } = gmailFixture(t)
  state.rows = [
    threadRow('older', -100),
    original,
    threadRow('other', 100),
    threadRow('sent', 200, ['SENT']),
    ...['DRAFT', 'SPAM', 'TRASH'].map((label) => threadRow(label, 300, ['INBOX', label])),
  ]
  const result = await kit.watchThread(sourceId, AbortSignal.timeout(5000))
  assert.deepEqual(result.errors, [])
  assert.equal(result.truncated, false)
  assert.deepEqual(
    result.items.map((item) => records.parseId(item.id)),
    ['sent', 'other', 'incoming', 'older'].map((key) => [account.id, 'mail', key]),
  )
  assert.equal(result.items[2].id, sourceId)
  assert.equal(result.items[0].sentByMe, true)
  assert.equal(result.items[1].sentByMe, false)
  assert.ok(result.items.every((item) => item.threadId === original.threadId && !('body' in item)))
  assert.equal(result.items[1].from, 'Sales <' + sender + '>')
  assert.equal(result.items[1].snippet, 'Short & clear other')
  assert.equal(result.items[1].date, new Date(Number(original.internalDate) + 100).toISOString())
  assert.deepEqual(
    calls.map(({ url }) => url.pathname),
    [gmail + 'messages/incoming', gmail + 'threads/thread_A'],
  )
  for (const { method, url } of calls) {
    assert.equal(method, 'GET')
    assert.equal(url.searchParams.get('format'), 'metadata')
    assert.doesNotMatch(url.searchParams.get('fields')!, /raw|body|parts|attachments/i)
  }
  assert.deepEqual(calls[1].url.searchParams.getAll('metadataHeaders'), ['From', 'To', 'Subject'])
})

test('a read-only Gmail grant suffices, invalid sources and disconnected or wrong services stop before reads', async (t) => {
  const { kit, sourceId, account, insert, calls, signed } = gmailFixture(t)
  insert({ ...account, actions: [], google: { services: ['gmail'] } }, account.id)
  const watch = (id: string) => kit.watchThread(id, AbortSignal.timeout(5000))
  assert.equal((await watch(sourceId)).items.length, 1)
  const before = calls.length
  for (const id of [
    'incoming',
    sourceId + '!',
    signed('incoming', account.id, 'file'),
    signed('incoming', 'other'),
  ])
    await assert.rejects(watch(id))
  await assert.rejects(kit.watchThread(sourceId, AbortSignal.abort()))
  insert({ ...account, google: { services: ['calendar'] } }, account.id)
  await assert.rejects(watch(sourceId))
  kit.disconnect(account.id)
  await assert.rejects(watch(sourceId))
  assert.equal(calls.length, before)
})

test('a receipt signs only a valid send-capable Gmail source and requires SENT on both reads', async (t) => {
  const { kit, records, state, account, calls, insert } = gmailFixture(t)
  const receipt = kit.sentMailSource(account.id, 'sent_1')
  assert.deepEqual(records.parseId(receipt), [account.id, 'mail', 'sent_1'])
  for (const bad of ['', '../secret', 'sent?format=raw', 'x'.repeat(1025)])
    assert.throws(() => kit.sentMailSource(account.id, bad))
  assert.throws(() => kit.sentMailSource('other', 'sent_1'))
  assert.equal(calls.length, 0)
  const watch = () => kit.watchThread(receipt, AbortSignal.timeout(5000), true)
  state.original.id = 'sent_1'
  await assert.rejects(watch())
  assert.equal(calls.length, 1, 'wrong-direction messages never reveal the conversation')
  state.original.labelIds = ['SENT']
  state.rows = [threadRow('sent_1', 0)]
  await assert.rejects(watch())
  state.rows = [threadRow('sent_1', 0, ['SENT']), threadRow('response', 100)]
  const data = await watch()
  assert.equal(data.items[1].id, receipt)
  assert.equal(data.items[1].sentByMe, true)
  insert({ ...account, actions: [], google: { services: ['gmail'] } }, account.id)
  assert.throws(() => kit.sentMailSource(account.id, 'sent_1'))
})

test('detail checks the signed kind before dispatching any provider call', async (t) => {
  const { kit, account, signed, sourceId, calls } = gmailFixture(t)
  const signal = AbortSignal.timeout(5000)
  await assert.rejects(kit.detail(sourceId, signal, true, 'issue'), /wrong type/)
  await assert.rejects(kit.detail(signed('event', account.id, 'event'), signal, true, 'mail'), /wrong type/)
  await assert.rejects(kit.detail(sourceId + '!', signal, true, 'mail'), /Invalid source/)
  assert.equal(calls.length, 0)
  assert.equal((await kit.detail(sourceId, signal, true, 'mail')).id, sourceId)
  assert.equal(calls.length, 1)
})

test('a watch refuses incomplete, moved, unsafe or inconsistent thread data rather than publishing partial evidence', async (t) => {
  const { kit, sourceId, state, original, sends } = gmailFixture(t)
  const watch = () => kit.watchThread(sourceId, AbortSignal.timeout(5000))
  for (const rows of [
    [],
    [threadRow('different', 0)],
    [original, original],
    [{ ...original, internalDate: '0' }],
    [{ ...original, threadId: 'wrong' }],
    [{ ...original, internalDate: String(Number(original.internalDate) + 1) }],
    [original, { ...threadRow('new', 1), internalDate: 'bad' }],
    [original, { ...threadRow('new', 1), threadId: 'wrong' }],
    [original, { ...threadRow('new', 1), payload: undefined! }],
    [original, ...Array.from({ length: 200 }, (_, i) => threadRow(String(i), i + 1))],
    ...['SENT', 'DRAFT', 'SPAM', 'TRASH'].map((label) => [{ ...original, labelIds: [label] }]),
  ]) {
    state.rows = rows
    await assert.rejects(watch())
  }
  state.rows = [original]
  state.threadId = 'another'
  await assert.rejects(watch())
  state.threadId = original.threadId
  state.original.id = 'someone_else'
  await assert.rejects(watch())
  state.original.id = original.id
  state.status = 403
  await assert.rejects(watch(), /denied/)
  assert.equal(sends.length, 0)
})
