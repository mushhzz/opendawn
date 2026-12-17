import assert from 'node:assert/strict'
import { test } from 'node:test'
import PostalMime from 'postal-mime'
import { Connectors } from '../server/connectors/index.ts'
import { enqueue, newTask } from '../server/intent.ts'
import { decide, prepare, reviewSchema } from '../server/reviews.ts'
import { mainId, type Approval, type ReviewAction } from '../shared/app.ts'
import { initialDraft, reviewAction } from '../src/plugins/reviewForm.ts'
import { localMessage, replyWarning } from '../src/plugins/mailDraft.ts'
import { gmail, gmailFixture, headers, rawMessage, sender, subject, threadRow } from './gmail-reply-fixture.ts'
import { appFixture, idle } from './harness.ts'

const change = { at: 1, settled: false, sources: [], threads: [] }
const blocked = (a: Approval) => {
  assert.equal(a.state, 'pending')
  assert.ok(a.action.type === 'draft_email' && a.action.replyBlocked)
  assert.ok(a.preview.includes(a.action.body))
  return a.action
}

test('the real worker carries a selected Gmail message into review without exposing its RFC headers to the model', async (t) => {
  const app = await appFixture(t, async function* () {
    yield JSON.stringify({
      subject: 'Model guess',
      body: 'Prepared by fixture',
      to: ['invented@example.org'],
      threadId: 'fake',
    })
  })
  const { store, sourceId, sends, calls } = gmailFixture(t, app.store)
  const out = enqueue(store, {
    channel: mainId,
    intent: 'email',
    sourceId,
    text: 'Draft a reply to this email for me to review.',
  })
  app.worker.kick()
  await idle(store)
  const message = store.need('messages', out.id)
  assert.equal(message.status, 'done', message.error)
  assert.ok(message.approval)
  const a = store.need('approvals', message.approval)
  assert.ok(a.action.type === 'send_email' && a.action.reply)
  assert.equal(a.action.reply.sourceId, sourceId)
  assert.deepEqual(a.action.to, [sender])
  assert.equal(a.action.subject, subject)
  assert.match(JSON.stringify(app.calls), /Private original body/)
  assert.doesNotMatch(JSON.stringify(app.calls), /original\.123@sender|root@first|second@second/)
  assert.equal(calls.length, 1)
  assert.equal(sends.length, 0)
})

test('an approved reply uses the provider account, exact decoded subject, RFC parent, full References and thread', async (t) => {
  const { store, kit, review, sourceId, sends, calls, original, account } = gmailFixture(t)
  const a = await review()
  assert.ok(a.action.type === 'send_email' && a.action.reply)
  assert.equal(a.action.reply.account, account.name)
  assert.equal(a.action.reply.sourceId, sourceId)
  assert.equal(a.action.reply.threadId, original.threadId)
  assert.deepEqual(a.action.to, [sender])
  assert.equal(a.action.subject, subject)
  assert.equal(a.action.cc, undefined)
  assert.doesNotMatch(
    JSON.stringify(a),
    /fake@example|wrong@example|original.123@sender|Private original|Invented/,
  )
  assert.equal(sends.length, 0)
  const draft = initialDraft({}, 'UTC', a.action)
  assert.ok(draft.type === 'send_email' && draft.reply)
  assert.equal(replyWarning(draft, kit.list()), undefined)
  draft.body = 'Edited by the owner.\nThanks.'
  const input = reviewAction(draft, kit.list(), [])
  assert.ok(!('reply' in input))
  const edited = prepare(store, kit, mainId, undefined, input, a)
  assert.ok(edited.action.type === 'send_email')
  assert.deepEqual(edited.action.reply, a.action.reply)
  await assert.rejects(decide(store, kit, a.id, 'approve', a.updatedAt), /latest version/)
  const afterRestart = new Connectors(store.db, store.dir)
  const result = await decide(store, afterRestart, a.id, 'approve', edited.updatedAt)
  assert.equal(result.state, 'approved', result.error)
  assert.equal(result.result?.id, 'sent-id')
  assert.match(result.result!.message, /accepted/)
  assert.doesNotMatch(result.result!.message, /delivered/i)
  assert.ok(result.result?.url?.endsWith('#all/' + original.threadId))
  assert.equal(sends.length, 1)
  assert.deepEqual(Object.keys(sends[0]).sort(), ['raw', 'threadId'])
  assert.equal(sends[0].threadId, original.threadId)
  const parsed = await PostalMime.parse(Buffer.from(sends[0].raw, 'base64url'))
  assert.equal(parsed.from?.address, account.name)
  assert.equal(parsed.to?.[0].address, sender)
  assert.equal(parsed.cc, undefined)
  assert.equal(parsed.subject, subject)
  assert.equal(parsed.inReplyTo, '<original.123@sender.example>')
  assert.deepEqual(parsed.references?.split(/\s+/), [
    '<root@first.example>',
    '<second@second.example>',
    '<original.123@sender.example>',
  ])
  assert.equal(parsed.text?.trim().replaceAll('\r\n', '\n'), draft.body)
  assert.deepEqual(
    calls.map(({ method, url }) => method + ' ' + url.pathname.slice(gmail.length)),
    [
      'GET messages/incoming',
      'GET profile',
      'GET messages/incoming',
      'GET threads/thread_A',
      'POST messages/send',
    ],
  )
  assert.equal(calls[3].url.searchParams.get('format'), 'metadata')
  assert.doesNotMatch(calls[3].url.searchParams.get('fields')!, /headers|snippet|raw|body/)
  await assert.rejects(decide(store, kit, a.id, 'approve', result.updatedAt), /changed/)
  assert.equal(sends.length, 1)
})

test('the client, model, search snippets and edited proposals cannot create, substitute or discard a binding', async (t) => {
  const { kit, store, plan, sourceId, review, calls, sends, signed } = gmailFixture(t)
  const detail = await kit.detail(sourceId)
  assert.doesNotMatch(JSON.stringify(detail), /original.123@sender/)
  const copy = JSON.parse(JSON.stringify(detail))
  copy.reply = { threadId: 'invented', messageId: '<forged@example.net>' }
  assert.equal(plan(copy).type, 'draft_email')
  const a = await review()
  assert.ok(a.action.type === 'send_email' && a.action.reply)
  const origin = a.action
  const save = (raw: ReviewAction, previous?: Approval) => prepare(store, kit, mainId, undefined, raw, previous)
  const clone = structuredClone(origin)
  assert.throws(() => save(reviewSchema.parse(clone)), /original Gmail/)
  assert.throws(() => kit.propose(clone), /changed/)
  assert.throws(() => reviewSchema.parse({ ...clone, threadId: 'forged' }))
  const alternate = { ...a.action.reply, sourceId: signed('different') }
  const switched = plan({ ...detail, id: signed('different') })
  assert.throws(() => save(switched), /changed/)
  assert.throws(() => save({ ...origin, to: ['other@example.org'] }), /original Gmail/)
  const previousCalls = calls.length
  for (const edit of [
    { ...origin, reply: alternate },
    { ...origin, reply: { ...a.action.reply, threadId: 'different' } },
    { ...origin, to: ['changed@example.org'] },
    { ...origin, cc: ['new@example.org'] },
    { ...origin, subject: 'Different' },
    { ...origin, connectorId: 'other' },
  ])
    assert.throws(() => save(reviewSchema.parse(edit), a), /message body/)
  const signedAction = store.proposal(a.id)
  await assert.rejects(
    kit.executeApproved({ ...signedAction, action: { ...origin, reply: alternate } }, 'tampered'),
    /changed/,
  )
  assert.equal(calls.length, previousCalls)
  const edited = save(reviewSchema.parse({ ...origin, body: 'Accepted suggestion' }), a)
  assert.ok(edited.action.type === 'send_email' && edited.action.reply)
  assert.deepEqual(edited.action.reply, origin.reply)
  assert.throws(() => save(origin, a), /new review/)
  for (const request of [
    'Reply to other@example.org.',
    'Reply from other@example.org.',
    'Reply and cc other@example.org.',
    'Reply with subject "Change this".',
  ])
    assert.equal(plan(detail, request).type, 'draft_email', request)
  assert.equal(sends.length, 0)
})

test('ambiguous or malformed headers, missing Gmail identity, sent mail and unsafe labels stay local', async (t) => {
  const { kit, store, state, original, plan, sourceId, account, sends } = gmailFixture(t)
  const detail = async () => kit.detail(sourceId)
  const omit = (name: string) => headers.filter((line) => !line.startsWith(name + ':'))
  for (const invalid of [
    omit('Message-ID'),
    omit('Subject'),
    omit('From'),
    [...headers, 'Message-ID: <duplicate@example.net>'],
    [...headers, 'Subject: another'],
    [...headers, 'From: other@example.net'],
    [...headers, 'Reply-To: attacker@example.net'],
    [...omit('From'), 'From: person@example.net, second@example.org'],
    [...omit('Message-ID'), 'Message-ID: not-an-id'],
    [...omit('Message-ID'), 'Message-ID: <one@example.net> <two@example.net>'],
    [...omit('Message-ID'), 'Message-ID: <x@example.net>\r\n Bcc: private@example.net'],
    [...omit('References'), 'References: <root@example.net> invalid'],
    [...omit('References'), 'References: <original.123@sender.example>'],
    [...omit('Subject'), 'Subject: =?UTF-8?B?' + Buffer.from('Bad\u202Esubject').toString('base64') + '?='],
  ]) {
    state.original.raw = rawMessage(invalid)
    const action = plan(await detail())
    assert.equal(action.type, 'draft_email', invalid.join(' / '))
    const a = prepare(store, kit, mainId, undefined, action)
    assert.equal(blocked(a).body, 'Reviewed body')
    assert.throws(() => store.proposal(a.id), /no longer available/)
  }
  state.original.raw = rawMessage()
  for (const label of ['SENT', 'DRAFT', 'SPAM', 'TRASH']) {
    state.original.labelIds = [label]
    assert.equal(plan(await detail()).type, 'draft_email')
  }
  state.original.labelIds = original.labelIds
  state.original.threadId = ''
  assert.equal(plan(await detail()).type, 'draft_email')
  state.original.threadId = original.threadId
  state.original.id = 'wrong'
  await assert.rejects(detail())
  state.original.id = original.id
  const source = await detail()
  for (const wrong of [
    { ...account, name: 'another@example.org' },
    { ...account, id: 'replacement' },
    { ...account, actions: [] },
    { ...account, sources: [] },
    { ...account, google: { ...account.google!, sendMail: false } },
  ])
    assert.equal(plan(source, undefined, [wrong]).type, 'draft_email')
  assert.equal(sends.length, 0)
})

test('RFC fallback starts References with a verified single parent, never an invented provider key', async (t) => {
  const { state, review, store, kit, sends } = gmailFixture(t)
  state.original.raw = rawMessage([...headers.slice(0, 4), 'In-Reply-To: <ancestor@test.example>'])
  const a = await review()
  const result = await decide(store, kit, a.id, 'approve', a.updatedAt)
  assert.equal(result.state, 'approved')
  const sent = await PostalMime.parse(Buffer.from(sends[0].raw, 'base64url'))
  assert.deepEqual(sent.references?.split(/\s+/), ['<ancestor@test.example>', '<original.123@sender.example>'])
})

test('an encoded line break in a subject remains visible as plain subject text and cannot add a recipient', async (t) => {
  const { state, review, store, kit, sends } = gmailFixture(t)
  state.original.raw = rawMessage([
    ...headers.filter((line) => !line.startsWith('Subject:')),
    'Subject: =?UTF-8?B?' + Buffer.from('Topic\r\nBcc: bad@example.org').toString('base64') + '?=',
  ])
  const a = await review()
  assert.ok(a.action.type === 'send_email' && a.action.subject === 'Topic Bcc: bad@example.org')
  const result = await decide(store, kit, a.id, 'approve', a.updatedAt)
  assert.equal(result.state, 'approved')
  const sent = await PostalMime.parse(Buffer.from(sends[0].raw, 'base64url'))
  assert.equal(sent.subject, a.action.subject)
  assert.equal(sent.bcc, undefined)
  assert.equal(sent.to?.length, 1)
  assert.equal(sent.to?.[0].address, sender)
})

test('a stale original, changed conversation or inability to check leaves the edited body local and non-promotable', async (t) => {
  const { store, kit, state, original, review, sends, account } = gmailFixture(t)
  const fresh = structuredClone(state.original)
  const initial = store.getMeta('preferences', {})
  for (const [reason, invalidate] of Object.entries({
    identity: () => {
      state.profile = 'someone.else@example.org'
    },
    denied: () => {
      state.status = 403
    },
    missing: () => {
      state.status = 404
    },
    moved: () => {
      state.original.threadId = 'new_thread'
    },
    deleted: () => {
      state.original.labelIds = ['TRASH']
    },
    date: () => {
      state.original.internalDate = String(Number(original.internalDate) + 1)
    },
    subject: () => {
      state.original.raw = rawMessage([...headers, 'Subject: Changed'])
    },
    body: () => {
      state.original.raw = rawMessage(headers, 'The premise changed')
    },
    sender: () => {
      state.original.raw = rawMessage(['From: wrong@example.net', ...headers.slice(1)])
    },
    parent: () => {
      state.original.raw = rawMessage(headers.map((line) => line.replace('original.123', 'newId')))
    },
    missingAnchor: () => {
      state.rows = []
    },
    movedAnchor: () => {
      state.rows = [{ ...original, threadId: 'different' }]
    },
    duplicateAnchor: () => {
      state.rows = [original, original]
    },
    newer: () => {
      state.rows = [original, threadRow('other', 1)]
    },
    sent: () => {
      state.rows = [original, threadRow('outgoing', 1, ['SENT'])]
    },
    sameTime: () => {
      state.rows = [threadRow('tie', 0), original]
    },
    unsorted: () => {
      state.rows = [threadRow('out_of_order', 1), original]
    },
    malformed: () => {
      state.rows = [original, { ...threadRow('bad', 1), internalDate: 'unknown' }]
    },
  })) {
    state.original = structuredClone(fresh)
    state.rows = [original]
    state.profile = account.name
    state.status = 200
    const a = await review()
    assert.ok(a.action.type === 'send_email')
    const edited = prepare(store, kit, mainId, undefined, { ...a.action, body: 'User edit ' + reason }, a)
    invalidate()
    const result = await decide(store, kit, a.id, 'approve', edited.updatedAt)
    const draft = blocked(result)
    assert.equal(draft.body, 'User edit ' + reason)
    assert.doesNotMatch(draft.replyBlocked!, /private error/)
    assert.throws(() => store.proposal(a.id), /no longer available/)
    await assert.rejects(decide(store, kit, a.id, 'approve', result.updatedAt), { status: 409 })
    const ui = initialDraft({}, 'UTC', draft)
    assert.ok(ui.type === 'send_email' && replyWarning(ui, kit.list()))
    assert.match(localMessage(ui), /X-Unsent: 1/)
    ui.body = 'More edits'
    const updated = prepare(store, kit, mainId, undefined, reviewAction(ui, kit.list(), []), result)
    assert.equal(blocked(updated).body, 'More edits')
    assert.throws(() => prepare(store, kit, mainId, undefined, a.action, updated), /message body/)
    assert.equal(sends.length, 0, reason)
  }
  assert.deepEqual(store.getMeta('preferences', {}), initial)
})

test('disconnects and replaced grants cannot retarget a pending reply, including a local body edit', async (t) => {
  const { store, kit, account, review, insert, sends, calls } = gmailFixture(t)
  const a = await review()
  const b = await review()
  const before = calls.length
  insert({ ...account, id: 'newGrant' }, account.id)
  const local = initialDraft({}, 'UTC', a.action)
  assert.ok(local.type === 'send_email')
  assert.ok(replyWarning(local, kit.list()))
  local.body = 'Retained'
  const edited = prepare(store, kit, mainId, undefined, reviewAction(local, kit.list(), []), a)
  assert.equal(blocked(edited).body, 'Retained')
  assert.match(blocked(await decide(store, kit, b.id, 'approve', b.updatedAt)).replyBlocked!, /access/)
  assert.equal(sends.length, 0)
  assert.equal(calls.length, before)
})

test('loss of read or send authorization during the last Gmail request preserves a body-editable local draft', async (t) => {
  const { store, kit, account, review, insert, sends, state } = gmailFixture(t)
  for (const revoke of [
    () => insert({ ...account, actions: [], google: { services: ['gmail'] } }, account.id),
    () => insert({ ...account, sources: [], google: { services: [] } }, account.id),
    () => kit.disconnect(account.id),
  ]) {
    insert(account, account.id)
    const a = await review()
    state.beforeThread = revoke
    const result = await decide(store, kit, a.id, 'approve', a.updatedAt)
    assert.equal(blocked(result).body, 'Reviewed body')
    assert.equal(sends.length, 0)
  }
})

test('new evidence blocks all approvals, including a change during the last Gmail read', async (t) => {
  const { store, kit, review, sends, state, calls } = gmailFixture(t)
  const browser = prepare(store, kit, mainId, undefined, { type: 'open_browser', url: 'https://example.org' })
  const a = await review()
  const before = calls.length
  for (const item of [browser, a]) {
    const changed = store.patch('approvals', item.id, { evidenceChange: change })
    await assert.rejects(decide(store, kit, item.id, 'approve', changed.updatedAt), { status: 409 })
    assert.equal(store.need('approvals', item.id).state, 'pending')
  }
  assert.equal(calls.length, before)
  const b = await review()
  state.beforeThread = () => {
    store.patch('approvals', b.id, { evidenceChange: change })
  }
  await assert.rejects(decide(store, kit, b.id, 'approve', b.updatedAt), { status: 409 })
  assert.equal(sends.length, 0)
  const pending = store.need('approvals', b.id)
  assert.equal(pending.state, 'pending')
  assert.deepEqual(pending.evidenceChange, change)
  const c = await review()
  state.beforeThread = () => {
    store.patch('approvals', c.id, { evidenceChange: change })
    state.rows.push(threadRow('newer', 500))
  }
  await assert.rejects(decide(store, kit, c.id, 'approve', c.updatedAt), { status: 409 })
  const updated = store.need('approvals', c.id)
  assert.equal(updated.state, 'pending')
  assert.ok(updated.action.type === 'send_email' && updated.action.reply)
  assert.deepEqual(updated.evidenceChange, change)
  assert.equal(sends.length, 0)
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM opendawn_connector_execution').get()?.n, 0)
})

test('a pre-threading approval for a source-backed reply cannot silently become standalone email', async (t) => {
  const { store, kit, account, sourceId, calls } = gmailFixture(t)
  const task = newTask(store, { channel: mainId, text: 'Draft a reply to this email.', sourceId }, 'input')
  const old = prepare(store, kit, mainId, task.id, {
    type: 'send_email',
    connectorId: account.id,
    to: [sender],
    subject: 'Old review',
    body: 'Keep this body',
  })
  const result = await decide(store, kit, old.id, 'approve', old.updatedAt)
  assert.equal(blocked(result).body, 'Keep this body')
  assert.equal(calls.length, 0)
})

test('only an explicit fresh server read can advance a flagged reply to a newer matching message', async (t) => {
  const { store, kit, review, plan, state, original, signed, sends } = gmailFixture(t)
  const a = await review()
  const prior = store.proposal(a.id)
  const rebind = (action: ReviewAction, previous: Approval) =>
    prepare(store, kit, mainId, undefined, action, previous, { rebind: true })
  const newer = threadRow('new_message', 1000)
  const lines = ['From: ' + sender, 'Subject: Re: ' + subject, 'Message-ID: <latest@example.org>']
  const read = async (row = newer, linesToUse = lines) => {
    state.original = { ...row, raw: rawMessage(linesToUse) }
    return plan(await kit.detail(signed(row.id)))
  }
  const fresh = await read()
  assert.ok(fresh.type === 'send_email' && fresh.reply)
  assert.throws(() => rebind(fresh, a), /latest version/)
  const flagged = store.patch('approvals', a.id, { evidenceChange: change })
  const refused = [
    structuredClone(fresh),
    { ...fresh, connectorId: 'different' },
    await read(threadRow('old', -1)),
    await read({ ...newer, threadId: 'different' }),
    await read(newer, ['From: someone@example.org', ...lines.slice(1)]),
    await read(newer, [lines[0], 'Subject: Updated', lines[2]]),
    await read(newer, [lines[0], 'Subject: Re: Re: ' + subject, lines[2]]),
  ]
  for (const action of refused) assert.throws(() => rebind(action, flagged))
  assert.deepEqual(store.proposal(a.id), prior)
  const candidate = await read()
  assert.ok(candidate.type === 'send_email')
  const updated = rebind({ ...candidate, body: 'User-approved revision' }, flagged)
  assert.ok(updated.action.type === 'send_email' && updated.action.reply)
  assert.equal(updated.id, a.id)
  assert.equal(updated.action.reply.sourceId, signed(newer.id))
  assert.equal(updated.action.subject, 'Re: ' + subject)
  assert.notEqual(store.proposal(a.id).id, prior.id)
  assert.deepEqual(updated.evidenceChange, change)
  await assert.rejects(decide(store, kit, a.id, 'approve', updated.updatedAt), { status: 409 })
  const reviewed = store.patch('approvals', a.id, { evidenceChange: undefined })
  assert.equal(sends.length, 0)
  state.rows = [original, newer, threadRow('draft', 2000, ['DRAFT'])]
  const result = await decide(store, kit, a.id, 'approve', reviewed.updatedAt)
  assert.equal(result.state, 'approved', result.error)
  const sent = await PostalMime.parse(Buffer.from(sends[0].raw, 'base64url'))
  assert.equal(sent.inReplyTo, '<latest@example.org>')
  assert.equal(sent.references, sent.inReplyTo)
  assert.equal(sent.subject, updated.action.subject)
  assert.equal(sent.text?.trim(), 'User-approved revision')
})

test('simultaneous approvals reserve one send even when Gmail returns the same stale snapshot', async (t) => {
  const { store, kit, review, sends } = gmailFixture(t)
  const [a, b] = await Promise.all([review(), review()])
  const results = await Promise.all([a, b].map((item) => decide(store, kit, item.id, 'approve', item.updatedAt)))
  assert.equal(results.filter((r) => r.state === 'approved').length, 1)
  assert.equal(sends.length, 1)
  assert.equal(store.db.prepare('SELECT state FROM opendawn_connector_execution').get()?.state, 'succeeded')
})

for (const [name, receipt] of Object.entries({
  wrongThread: () => Response.json({ id: 'sent', threadId: 'another' }),
  noThread: () => Response.json({ id: 'sent' }),
  missingId: () => Response.json({ threadId: 'thread_A' }),
  sameId: () => Response.json({ id: 'incoming', threadId: 'thread_A' }),
  earlierId: () => Response.json({ id: 'earlier', threadId: 'thread_A' }),
  unconfirmed: () => Response.json({ error: 'Private error', id: 'sent', threadId: 'thread_A' }),
  denied: () => Response.json({ error: 'Private error' }, { status: 401 }),
  lost: () => {
    throw new Error('Response lost')
  },
})) {
  test('Gmail ' + name + ' is unconfirmed, never retried through a restart or second review', async (t) => {
    const { store, kit, state, review, sends } = gmailFixture(t)
    state.rows.unshift(threadRow('earlier', -100))
    state.receipt = receipt
    const a = await review()
    const b = await review()
    const result = await decide(store, kit, a.id, 'approve', a.updatedAt)
    assert.equal(result.state, 'failed')
    assert.match(result.error!, /may have been sent.*Check Sent/)
    assert.doesNotMatch(result.error!, /Private error/)
    assert.equal(result.result, undefined)
    assert.match(result.preview, /Reviewed body/)
    const restarted = new Connectors(store.db, store.dir)
    await assert.rejects(decide(store, restarted, a.id, 'approve', result.updatedAt), /changed/)
    await assert.rejects(restarted.executeApproved(store.proposal(b.id), b.id), { code: 'duplicate' })
    assert.equal(sends.length, 1)
  })
}
