import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { SourceItem } from '../shared/connectors.ts'
import type { ModelRequest } from '../shared/providers.ts'
import { assess, type Assessment } from '../server/proactive/assess.ts'
import { routineMail } from '../server/proactive/judgment.ts'
import { candidates, observationLimit, reconcile } from '../server/proactive/state.ts'
import { job, workspace } from './harness.ts'

const now = Date.parse('2026-11-05T09:00:00Z')
function mail(id: string, snippet: string, overrides: Partial<SourceItem> = {}): SourceItem {
  return {
    id,
    threadId: id,
    title: 'Harbor survey',
    snippet,
    connectorId: 'test',
    source: 'Synthetic mail',
    from: 'Jae <jae@example.test>',
    kind: 'mail',
    date: new Date(now).toISOString(),
    ...overrides,
  }
}

function proposal(row: SourceItem, index: number, kind: Assessment['kind'] = 'request') {
  return { refs: [index + 1], kind, title: 'Review ' + row.title, quote: row.snippet, due: '', priority: 'now' }
}

function fixture(t: TestContext) {
  const s = workspace(t)
  s.meta('preferences', { ...s.settings, timezone: 'UTC' })
  const j = job(s, 'Check', 'checkin')
  const calls: ModelRequest[] = []
  const check = (rows: SourceItem[], response: unknown, follow?: unknown, allowed?: () => boolean) => {
    let count = 0
    return assess(
      s,
      j,
      rows,
      now,
      new AbortController().signal,
      async function* (request) {
        calls.push(request)
        yield JSON.stringify(++count === 1 ? response : follow)
      },
      allowed,
    )
  }
  return { s, j, check, calls }
}

test('literal quotations cannot turn a campaign, receipt, progress note or somebody else’s work into a blocker', async (t) => {
  const { check } = fixture(t)
  const rows = [
    mail('sale', 'Choose your upgrade today. Save 40% on annual plans! Manage preferences or unsubscribe.'),
    mail('receipt', 'Your payment was received. This receipt is for your records.'),
    mail('update', 'FYI, the survey opened today. No action required.'),
    mail('delegate', 'I asked Lin to sign the survey by Friday. Keeping you in the loop.'),
    mail('promise', 'I’ll send you the survey results tomorrow.'),
    mail('other', 'The survey team is blocked until Lin approves the release.'),
    mail('done', 'Thanks, we already submitted the survey.'),
    mail('progress', 'We are still reviewing the survey responses.'),
  ]
  assert.deepEqual(await check(rows, { actions: rows.map((r, n) => proposal(r, n, 'blocked')) }), [])
})

test('a genuine customer question survives automated mail and routine language, without manufactured urgency', async (t) => {
  const { check } = fixture(t)
  const rows = [
    mail('client', 'We cannot launch until you approve the survey. Can you confirm the final version?'),
    mail('implicit', 'Monday or Wednesday for the survey?'),
    mail('review', 'Please review the newsletter copy before it goes out.'),
    mail('bot', 'Payment failed. Please update your billing address today to avoid losing access.', {
      from: 'Billing <no-reply@example.test>',
    }),
    mail('follow', 'The last stage is complete. Could you send the survey map for the next stage?'),
  ]
  const actions = rows.map((r, n) => proposal(r, n, n === 1 ? 'decision' : 'request'))
  actions[0].priority = 'later'
  const results = await check(rows, { actions })
  assert.deepEqual(
    results?.map((a) => [a.items[0].id, a.important]),
    [
      ['client', true],
      ['implicit', false],
      ['review', false],
      ['bot', true],
      ['follow', false],
    ],
  )
})

test('the next actor is independent of a proposed action and dispatch direction', async (t) => {
  const { check } = fixture(t)
  const sent = { sentByMe: true, to: ['Jae'] }
  const rows = [
    mail('other', 'Could you sign the Harbor survey, Lin?'),
    mail('bulk', 'Could you choose your favorite survey in our reader poll?'),
    mail('info', 'Please see our survey report.'),
    mail('mine', 'I’ll send the revised map by Friday.', sent),
    mail('handed-off', 'Could you send me the revised map by Friday?', sent),
    mail('fulfilled', 'I’ve already sent the revised map.', sent),
    mail('sender', 'I’ll circulate a new map tomorrow.'),
    mail('my-ask', 'Can you ask Lin for the signed map?'),
  ]
  const kinds = [
    'request',
    'decision',
    'request',
    'commitment',
    'waiting',
    'commitment',
    'waiting',
    'request',
  ] as const
  const labels = [
    'other_party',
    'bulk',
    'informational',
    'owner_promise',
    'delegated',
    'owner_promise',
    'delegated',
    'owner',
  ]
  const results = await check(rows, { labels, actions: rows.map((r, n) => proposal(r, n, kinds[n])) })
  assert.deepEqual(
    results?.map((a) => [a.items[0].id, a.kind, a.important]),
    [
      ['mine', 'commitment', false],
      ['handed-off', 'waiting', false],
      ['my-ask', 'request', false],
    ],
  )
})

test('only current, explicit settlement evidence can retire work, never a subject or quoted history', async (t) => {
  const { check } = fixture(t)
  const rows = [
    mail('thanks', 'Thanks, I received the file.'),
    mail('not-yet', 'The survey is not complete.'),
    mail('remaining', 'The map is complete. Please sign the final survey.'),
    mail('subject', 'We still need your signature.', { title: 'Survey completed' }),
    mail('history', 'Still waiting. On Monday Jae wrote: The survey is complete.'),
    mail('question', 'Is the survey complete?'),
    mail('done', 'The survey has been cancelled. No reply needed.'),
  ]
  const actions = rows.map((r, n) => proposal(r, n, 'closed'))
  actions[1].quote = 'complete'
  actions[2].quote = 'The map is complete.'
  actions[3].quote = rows[3].title
  actions[4].quote = 'The survey is complete.'
  assert.deepEqual(
    (await check(rows, { actions }))?.map((a) => a.items[0].id),
    ['done'],
  )
})

test('dense pages allow an action for every distinct outcome before recording the batch', async (t) => {
  const { s, j, calls, check } = fixture(t)
  const rows = Array.from({ length: 24 }, (_, n) => mail(String(n), 'Please send the map for site ' + n + '.'))
  const batch = candidates(s, j, rows, now)
  const results = await check(batch, {
    labels: rows.map(() => 'owner'),
    actions: rows.map((row, n) => proposal(row, n)),
  })
  assert.equal(results?.length, rows.length)
  assert.equal(calls.length, 1)
  assert.match(JSON.stringify(calls[0].jsonSchema), /"actions":\{"type":"array","maxItems":24/)
  const changes = reconcile(s, j, rows, batch, results!, now, new Set())
  assert.equal(changes.added.length, rows.length)
  assert.deepEqual(candidates(s, j, rows, now), [])
})

test('reported questions, informational imperatives and quoted replies cannot change who owes the work', async (t) => {
  const { check, calls } = fixture(t)
  const rows = [
    mail('third-party', 'The budget is on hold until Lin signs. Just keeping you informed.'),
    mail('reported', 'I asked Lin, “Can you send the permits today?”'),
    mail('cc', 'I’ve assigned this to Jo. Please keep this copy for your records.'),
    mail('auto', 'Your invoice is ready. Please do not reply to this message.'),
    mail('note', 'Please note that no action is required.'),
    mail('history', 'Received, thank you. On November 2 at 3:15, Lee wrote: Can you choose an option?'),
    mail('record', 'Your package arrived today. If you have any questions, please contact support.'),
    mail('negated', 'You do not need to sign the form.'),
  ]
  const actions = rows.map((row, n) => proposal(row, n, 'blocked'))
  actions[1].quote = 'Can you send the permits today?'
  actions[5].quote = 'Can you choose an option?'
  actions[7].quote = 'need to sign the form'
  assert.deepEqual(
    (await check(rows, { labels: rows.map(() => 'owner'), actions }))?.map((a) => a.items[0].id),
    [],
  )
  assert.doesNotMatch(calls[0].messages[0].content, /Can you choose an option/)
})

test('routine mail is recognizable without a live model even on stored citation fields', () => {
  const routine = [
    mail('a', 'Want to save today? View in your browser. Unsubscribe.'),
    mail('b', 'Please keep this receipt for your records.', { title: 'Payment confirmation' }),
    mail('c', 'Choose a plan today! Get 50% off before midnight.'),
    mail('d', 'Your monthly update is here. Please do not reply.'),
    mail('e', 'Pick your favorites today. Unsubscribe here.', { title: 'Weekly newsletter' }),
    mail('f', 'FYI only. The harbor meeting has been rescheduled.'),
  ]
  const real = [
    mail('g', 'Could you approve the newsletter layout? It mentions the sale and unsubscribe link.'),
    mail('h', 'We cannot proceed without your approval.', { title: 'Receipt' }),
    mail('i', 'Payment failed. Please update your details today.', { from: 'noreply@example.test' }),
    mail('j', 'The old order is done. Please check the new invoice.'),
    mail('k', 'Choose one of the new logo designs by Friday.', { title: 'Weekly newsletter' }),
    mail('l', 'I’ll send the slides tomorrow.', { sentByMe: true }),
    mail('m', 'FYI', { kind: 'reminder' }),
  ]
  assert.deepEqual(
    routine.filter((row) => !routineMail(row)).map((row) => row.id),
    [],
  )
  assert.deepEqual(
    real.filter(routineMail).map((row) => row.id),
    [],
  )
})

test('an affirmative judgment can recover an omitted obligation once, with fresh references and another exact quote', async (t) => {
  const { check, calls } = fixture(t)
  const rows = [
    mail('a', 'Please send the maps.'),
    mail('b', 'Please confirm the vessel registration by Friday.', { body: 'Private attachment text' }),
    mail('c', 'Can you correct the final color?'),
    mail('d', 'Your receipt is attached.', { title: 'Payment receipt' }),
  ]
  const initial = { labels: ['owner', 'owner', 'owner', 'informational'], actions: [proposal(rows[0], 0)] }
  const retry = {
    labels: ['owner', 'owner'],
    actions: [
      { ...proposal(rows[1], 0), due: 'by Friday' },
      { ...proposal(rows[2], 1), quote: 'A different color.' },
    ],
  }
  const result = await check(rows, initial, retry, () => true)
  assert.equal(calls.length, 2)
  const records = JSON.parse(calls[1].messages[0].content).records
  assert.deepEqual(
    records.map((r: { text: string }) => r.text),
    [rows[1].snippet, rows[2].snippet],
  )
  assert.doesNotMatch(JSON.stringify(calls), /Private attachment/)
  assert.deepEqual(
    result?.map((a) => a.items[0].id),
    ['a', 'b'],
  )
  assert.equal(result?.[1].due, '2026-11-06')
  assert.equal(result?.[1].items[0], rows[1])
  assert.deepEqual(
    (await check(rows, initial))?.map((a) => a.items[0].id),
    ['a'],
  )
  assert.equal(calls.length, 3)
  let permits = 0
  assert.equal(await check(rows, initial, retry, () => ++permits === 1), undefined)
  assert.equal(calls.length, 5)
})

test('a missing action retry cannot adopt old, ambiguous or closed mail or change the next actor', async (t) => {
  const { check, calls } = fixture(t)
  const earlier = mail('old', 'Could you send the estimate?')
  const rows = [
    earlier,
    mail('new', 'We already have the estimate.', {
      threadId: earlier.id,
      date: new Date(now + 1000).toISOString(),
    }),
    mail('sent', 'I’ll send you the schedule.', { sentByMe: true }),
    mail('ambiguous', 'Could you check this today?'),
    mail('tied', 'Could you check this tomorrow?', { threadId: 'ambiguous' }),
  ]
  assert.deepEqual(
    await check(
      rows,
      { labels: ['owner', 'informational', 'delegated', 'owner', 'owner'], actions: [] },
      { labels: ['owner_promise'], actions: [proposal(rows[2], 0, 'commitment')] },
      () => true,
    ),
    [],
  )
  assert.equal(calls.length, 2)
  assert.deepEqual(
    JSON.parse(calls[1].messages[0].content).records.map((r: { text: string }) => r.text),
    [rows[2].snippet],
  )
})

test('observation retention covers busy mailboxes without storing evidence text', (t) => {
  const { s, j } = fixture(t)
  const row = mail('last', 'Can you check the site map?')
  const old = Object.fromEntries(Array.from({ length: observationLimit }, (_, i) => ['row' + i, 'stamp']))
  s.meta('observations', old)
  reconcile(s, j, [row], [row], [], now, new Set())
  const saved = s.getMeta<Record<string, string>>('observations', {})
  assert.equal(observationLimit, 4096)
  assert.equal(Object.keys(saved).length, observationLimit)
  assert.equal(saved.row0, undefined)
  assert.equal(saved.row1, 'stamp')
  assert.doesNotMatch(JSON.stringify(saved), /site map|last|Jae|Harbor/)
  assert.deepEqual(candidates(s, j, [row], now), [])
})

test('a supplier-first group supports an implied client ask without changing the intended recipient', async (t) => {
  const { check, calls } = fixture(t)
  const supplier = mail(
    'supplier',
    'We still need a call to confirm the Cedar equipment quote and financing terms. When can we talk?',
    { title: 'Cedar equipment quote supplier call' },
  )
  const client = mail(
    'lee',
    'Could you send me the Cedar equipment quote with financing terms? I need the final figure once you confirm it with the supplier.',
    { title: 'Cedar equipment quote and financing', from: 'Lee <lee@example.test>' },
  )
  const quote = 'I need the final figure once you confirm it with the supplier.'
  const findings = await check(
    [supplier, client],
    {
      labels: ['owner', 'owner'],
      actions: [
        {
          refs: [2, 1],
          kind: 'blocked',
          title: 'Confirm Cedar equipment quote and financing terms with supplier and send final figure to Lee',
          quote,
          due: '',
          priority: 'now',
        },
      ],
    },
    undefined,
    () => true,
  )
  assert.equal(calls.length, 1)
  assert.equal(findings?.length, 1)
  assert.deepEqual(findings[0].items, [client, supplier])
  assert.equal(findings[0].quote, quote)
})

test('an informational label with an exact grouped closure verifies only the changed primary thread', async (t) => {
  const { s, j, check, calls } = fixture(t)
  const primary = mail(
    'ana',
    'The press is on hold until you choose the Cedar print finish. Can you confirm matte or gloss by noon tomorrow?',
    {
      title: 'Cedar print run',
      from: 'Ana <ana@example.test>',
    },
  )
  const secondary = mail(
    'jo',
    'The Cedar printer is waiting on your finish choice too. Please confirm matte or gloss by noon tomorrow.',
    {
      title: 'Cedar print finish',
      from: 'Jo <jo@example.test>',
    },
  )
  const start = [primary, secondary]
  const [task] = reconcile(
    s,
    j,
    start,
    start,
    [
      {
        items: start,
        kind: 'decision',
        title: 'Choose the print finish',
        quote: primary.snippet,
        important: true,
      },
    ],
    now,
    new Set(),
  ).added
  s.patch('tasks', task.id, { status: 'input' })
  const draft = s.put('approvals', {
    id: 'draft',
    createdAt: now,
    updatedAt: now,
    task: task.id,
    channel: j.compose.channel,
    title: 'Finish choice',
    state: 'pending',
    preview: 'Review the finish',
    action: {
      type: 'draft_email',
      to: ['ana@example.test'],
      subject: primary.title,
      body: 'This remains editable.',
    },
  })
  const solved = mail(
    'solved',
    'The Cedar print finish is settled. We printed the matte version. No reply needed.',
    {
      title: 'Re: Cedar print run',
      from: primary.from,
      threadId: primary.id,
      date: new Date(now + 60000).toISOString(),
    },
  )
  const rows = [solved, ...start]
  const reply = { resolutionQuotes: [solved.snippet] }
  const actions = await check(
    rows,
    {
      labels: ['informational', 'owner', 'owner'],
      actions: [
        {
          refs: [1, 2, 3],
          kind: 'closed',
          title: 'Confirm Cedar print finish',
          quote: solved.snippet,
          due: 'noon tomorrow',
          priority: 'later',
        },
      ],
    },
    reply,
    () => true,
  )
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].jsonSchema?.required, ['resolutionQuotes'])
  assert.deepEqual(
    JSON.parse(calls[1].messages[0].content).records.map((r: { text: string }) => r.text),
    [solved.snippet],
  )
  assert.deepEqual(
    actions?.map((a) => [a.kind, a.items]),
    [['closed', [solved]]],
  )
  const changes = reconcile(s, j, rows, rows, actions!, now + 60000, new Set())
  assert.equal(changes.retired, 0)
  const held = s.need('approvals', draft.id)
  assert.equal(held.evidenceChange?.settled, true)
  assert.equal(held.evidenceChange?.sources[0].id, solved.id)
  assert.deepEqual(held.action, draft.action)
  assert.equal(held.state, 'pending')
})

test('a different sender can hold a request but only the owner or its original sender can retire it', async (t) => {
  const { s, j, check } = fixture(t)
  const source = mail('survey', 'Can you approve the site plan?')
  const [task] = reconcile(
    s,
    j,
    [source],
    [source],
    (await check([source], { actions: [proposal(source, 0, 'decision')] }))!,
    now,
    new Set(),
  ).added
  const update = async (row: SourceItem) => {
    const actions = await check([row], { labels: ['closed'], actions: [proposal(row, 0, 'closed')] })
    return reconcile(s, j, [row], [row], actions!, Date.parse(row.date), new Set())
  }
  const outsider = mail('outside', 'The site plan is complete. No action needed.', {
    threadId: source.id,
    from: 'Lee <lee@example.test>',
    date: new Date(now + 5000).toISOString(),
  })
  assert.equal((await update(outsider)).retired, 0)
  const held = s.need('tasks', task.id)
  assert.equal(held.status, 'suggested')
  assert.equal(held.finding?.needsCheck?.source.id, outsider.id)
  const owner = { ...outsider, id: 'mine', sentByMe: true, date: new Date(now + 6000).toISOString() }
  assert.equal((await update(owner)).retired, 1)
  assert.equal(s.need('tasks', task.id).status, 'archived')
})

test('a literal date needs an associated obligation, and a model cannot promote casual timing to a blocker', async (t) => {
  const { check } = fixture(t)
  const rows = [
    mail('date', 'I sent the drawings today. Please look when you have time.'),
    mail('range', 'Can you meet between Monday and Wednesday?'),
    mail('vague', 'Please share the survey when you can, no rush.'),
    mail('real', 'Can you approve the survey by Friday?'),
    mail('before', 'We need your answer. Deadline Friday.'),
  ]
  const due = ['today', 'between Monday and Wednesday', '', 'by Friday', 'Friday']
  const result = await check(rows, {
    labels: rows.map(() => 'owner'),
    actions: rows.map((row, n) => ({ ...proposal(row, n, 'blocked'), due: due[n] })),
  })
  assert.deepEqual(
    result?.map((a) => a.due),
    [undefined, undefined, undefined, '2026-11-06', '2026-11-06'],
  )
  assert.equal(
    result?.some((a) => a.important || a.kind === 'blocked'),
    false,
  )
})

test('misaligned labels cannot bypass a disposition and old label names still work', async (t) => {
  const { check } = fixture(t)
  const rows = [mail('a', 'Can you sign the map?'), mail('b', 'Please send the outline.')]
  const actions = [proposal(rows[0], 0), proposal(rows[1], 1)]
  assert.equal(await check(rows, { labels: ['bulk'], actions }), undefined)
  assert.equal(await check(rows, { labels: ['owner', 'misaligned'], actions }), undefined)
  assert.deepEqual(
    (await check(rows, { labels: ['ignore', 'request'], actions }))?.map((a) => a.items[0].id),
    ['b'],
  )
})

test('stale subjects and unseen history cannot prove a task or a model-invented amount', async (t) => {
  const { check, calls } = fixture(t)
  const title = 'Re: Can you approve the Harbor permit?'
  const rows = [
    mail('stale', 'Thanks, we are all done.', { title }),
    mail('received', 'Received with thanks.', { title }),
    mail('amount', 'Can you approve the Harbor permit? On Wednesday Jo wrote: Original cost $5000.'),
    mail('hidden', 'Can you review the permit? ' + 'X'.repeat(430) + ' Please approve the hidden change.'),
    mail('direct', '', { title: 'Could you approve the Harbor permit?' }),
    mail('shortened', 'Can you approve the $950 Harbor permit?'),
  ]
  const actions = rows.map((row, n) => proposal(row, n))
  actions[0].quote = title
  actions[1].quote = title
  actions[2].quote = 'Can you approve the Harbor permit?'
  actions[2].title = 'Approve a $5000 Harbor permit'
  actions[3].quote = 'Please approve the hidden change.'
  actions[4].quote = rows[4].title
  actions[5].title = 'Approve a $95 Harbor permit'
  const result = await check(rows, { actions })
  assert.deepEqual(
    result?.map((a) => a.items[0].id),
    ['amount', 'direct', 'shortened'],
  )
  assert.equal(result?.[0].title, 'Review Harbor survey')
  assert.equal(result?.[2].title, 'Review Harbor survey')
  assert.doesNotMatch(JSON.stringify(calls), /5000|hidden change/)
})

test('strong evidence can prompt a fresh check of a missed blocker or promise, never a mechanical task', async (t) => {
  const { check, calls } = fixture(t)
  const rows = [
    mail('blocked', 'The crew cannot proceed without your decision.'),
    mail('promise', 'I’ll send the updated survey tomorrow.', { sentByMe: true }),
    mail('bulk', 'We are waiting for you to subscribe.'),
    mail('other', 'We are waiting for you, Lin, to sign.'),
    mail('info', 'I’ll send you the map tomorrow.'),
    mail('unclear', 'What a wonderful day!'),
  ]
  const initial = {
    labels: ['informational', 'ignore', 'bulk', 'other_party', 'informational', 'ignore'],
    actions: [],
  }
  const actions = [proposal(rows[0], 0, 'blocked'), proposal(rows[1], 1, 'commitment')]
  const verified = await check(rows, initial, { labels: ['owner', 'owner_promise'], actions }, () => true)
  assert.equal(calls.length, 2)
  assert.deepEqual(
    JSON.parse(calls[1].messages[0].content).records.map((r: { text: string }) => r.text),
    rows.slice(0, 2).map((r) => r.snippet),
  )
  assert.deepEqual(
    verified?.map((a) => [a.kind, a.important]),
    [
      ['blocked', true],
      ['commitment', false],
    ],
  )
  assert.deepEqual(await check(rows, initial, { actions }, () => true), [])
  assert.deepEqual(await check(rows, initial, { labels: ['ignore', 'ignore'], actions }, () => true), [])
  assert.equal(calls.length, 6)
})

test('a reversed action kind is repaired only when the named actor and quote agree on direction', async (t) => {
  const { check } = fixture(t)
  const sent = { sentByMe: true }
  const rows = [
    mail('ask', 'Could you send the signed form tomorrow?', sent),
    mail('promise', 'I will send the drawing.', sent),
    mail('wrong', 'I will send the sketch.', sent),
    mail('blocked', 'The crew is waiting on your approval.'),
    mail('no-promise', 'I will not send the invoice.', sent),
  ]
  const kinds = ['commitment', 'waiting', 'waiting', 'waiting', 'commitment'] as const
  const findings = await check(rows, {
    labels: ['delegated', 'owner_promise', 'delegated', 'owner', 'owner_promise'],
    actions: rows.map((row, n) => proposal(row, n, kinds[n])),
  })
  assert.deepEqual(
    findings?.map((a) => [a.items[0].id, a.kind, a.important]),
    [
      ['ask', 'waiting', false],
      ['promise', 'commitment', false],
      ['blocked', 'blocked', true],
    ],
  )
})

test('a shared topic cannot fold a bulk mailing or an independent owner promise into a client task', async (t) => {
  const { check } = fixture(t)
  const rows = [
    mail('client', 'Could you approve the Harbor survey?'),
    mail('advert', 'Harbor deals. Upgrade now and save 60% today. Unsubscribe.'),
    mail('promise', 'I’ll send Jo the revised Harbor budget.', { sentByMe: true }),
    mail('supplier', 'The printer needs the Harbor survey dimensions before producing the proof.'),
  ]
  const grouped = { ...proposal(rows[0], 0, 'decision'), refs: [1, 2, 3, 4] }
  const results = await check(rows, {
    labels: ['owner', 'bulk', 'owner_promise', 'other_party'],
    actions: [grouped, proposal(rows[2], 2, 'commitment')],
  })
  assert.deepEqual(
    results?.map((a) => a.items.map((r) => r.id)),
    [['client', 'supplier'], ['promise']],
  )
})
