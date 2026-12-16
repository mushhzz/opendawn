import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emailRecipients } from '../server/recipients.ts'
import { planAction } from '../server/reviews.ts'
import { job, workspace } from './harness.ts'
import type { Connector, SourceItem } from '../shared/connectors.ts'

test('email addresses used as examples, exclusions or body text stay out of the recipient list', () => {
  const send = { to: ['a@example.com'] }
  for (const note of [
    'saying “Contact sam@example.org.”',
    'about the outage at sam@example.org',
    'with subject "Send to sam@example.org" and body "Our new contact is sam@example.org."',
    'and mention sam@example.org',
    ', not sam@example.org',
    'but do not send it to sam@example.org',
    'and tell them to contact sam@example.org',
    'from sender@example.org',
    'with the body: Please reply to sam@example.org.',
    'with code `sam@example.org`',
    'using their old message.\n\nTo: sam@example.org',
  ])
    assert.deepEqual(emailRecipients('Draft an email to a@example.com ' + note), send, note)
  assert.deepEqual(emailRecipients('Draft an email to Maya saying “Reach me at contact@example.net”'), { to: [] })
  assert.deepEqual(emailRecipients('Write an email about amy@example.org.'), { to: [] })
  assert.deepEqual(emailRecipients('Do not send an email to amy@example.org.'), { to: [] })
})

test('recipient lists preserve To, Cc, aliases, addresses with names and unique routing', () => {
  assert.deepEqual(
    emailRecipients('Email sam+work@example.com and Al@example.org, cc kim@example.net, SAM+work@example.com.'),
    {
      to: ['sam+work@example.com', 'Al@example.org'],
      cc: ['kim@example.net'],
    },
  )
  assert.deepEqual(emailRecipients('Write to Sam Zhao <sam@example.org>, CC: "Lu" <lu@example.org> about art.'), {
    to: ['sam@example.org'],
    cc: ['lu@example.org'],
  })
  assert.deepEqual(emailRecipients('Send an email from personal@example.org to the team at team@example.net'), {
    to: ['team@example.net'],
  })
  assert.deepEqual(emailRecipients('Draft an email to alex@example.org; bob@example.org, and liv@example.org'), {
    to: ['alex@example.org', 'bob@example.org', 'liv@example.org'],
  })
  assert.throws(() => emailRecipients('Email sam@example.net and Bcc kim@example.net.'), /Bcc/)
})

test('a linked email can name its recipient after a reference to the earlier output', () => {
  for (const reference of ['about it', 'regarding this', 'about that', 'about them']) {
    assert.deepEqual(
      emailRecipients(
        'Draft an email ' + reference + ' to lee@example.org cc pat@example.com saying “Copy sales@example.org”',
      ),
      { to: ['lee@example.org'], cc: ['pat@example.com'] },
    )
  }
  assert.deepEqual(emailRecipients('Draft an email about forwarding it to lee@example.org'), { to: [] })
  assert.deepEqual(emailRecipients('Draft an email saying “send it to lee@example.org”'), { to: [] })
})

test('a reply only fills the actual sender when a single mailbox can be identified', () => {
  assert.deepEqual(
    emailRecipients('Draft a reply to this email.', '"Contact abuse@example.com" <alice@example.org>'),
    { to: ['alice@example.org'] },
  )
  assert.deepEqual(
    emailRecipients(
      'Draft a reply to this email asking them to copy sam@example.org.',
      'Alice <alice@example.org>',
    ),
    { to: ['alice@example.org'] },
  )
  assert.deepEqual(emailRecipients('Draft an email to Jo.', 'Alice <alice@example.org>'), { to: [] })
  assert.deepEqual(emailRecipients('Draft a reply.', 'Alice <alice@example.org>, Sue <sue@example.org>'), {
    to: [],
  })
})

test('a reviewable Gmail proposal uses the specified recipient and body unchanged and omits model addresses', (t) => {
  const s = workspace(t)
  const request = job(
    s,
    'Draft an email to sam@example.org cc ann@example.org saying “Contact info@example.org.”',
    'action',
  )
  const payload = JSON.stringify({ subject: 'Event', body: 'Model text.', to: ['invented@example.net'] })
  const account = { id: 'sender', kind: 'google', name: 'Example Gmail', actions: ['send_email'] } as Connector
  const action = planAction(request, payload, [account], [], 'Australia/Melbourne')
  assert.deepEqual(action, {
    type: 'send_email',
    connectorId: 'sender',
    to: ['sam@example.org'],
    cc: ['ann@example.org'],
    subject: 'Event',
    body: 'Contact info@example.org.',
  })
  const without = job(s, 'Draft an email to Jane about info@example.org.', 'action')
  const draft = planAction(without, payload, [account], [], 'Australia/Melbourne')
  assert.equal(draft.type, 'draft_email')
  assert.deepEqual(draft.to, [])
})

const original: Connector = {
  id: 'original',
  kind: 'google',
  name: 'work@example.org',
  actions: ['send_email'],
  sources: ['mail'],
  createdAt: '2026-01-01',
}
const alternate: Connector = { ...original, id: 'other', name: 'personal@example.org' }
const incoming: SourceItem = {
  id: 'message',
  connectorId: original.id,
  kind: 'mail',
  source: original.name,
  title: 'Workshop',
  snippet: 'What time?',
  from: 'Kim <kim@example.org>',
  date: '2026-01-02',
}
const generated = JSON.stringify({
  subject: 'Re: Workshop',
  body: 'At noon.',
  from: alternate.name,
  connectorId: alternate.id,
})

test('a reply never adopts another sender after a grant change or from a body or model suggestion', (t) => {
  const store = workspace(t)
  const request = job(store, 'Draft a reply saying “Ask personal@example.org.”', 'action', {
    sourceId: incoming.id,
  })
  const draft = {
    type: 'draft_email',
    to: ['kim@example.org'],
    subject: 'Re: Workshop',
    body: 'Ask personal@example.org.',
  }
  const readOnly: Connector = { ...original, actions: [] }
  for (const list of [[alternate], [readOnly, alternate], [{ ...original, id: 'reconnected' }]]) {
    assert.deepEqual(planAction(request, generated, list, [incoming], 'UTC'), draft)
  }
  const other = { ...incoming, id: 'other-item', connectorId: alternate.id, from: 'other@example.org' }
  const accounts = [alternate, original]
  assert.deepEqual(planAction(request, generated, accounts, [other, incoming], 'UTC'), {
    ...draft,
    type: 'send_email',
    connectorId: original.id,
  })
  assert.deepEqual(planAction(request, generated, accounts, [other], 'UTC'), { ...draft, to: [] })
  const unspecified = job(store, request.compose.text, 'action')
  assert.deepEqual(planAction(unspecified, generated, accounts, [other, incoming], 'UTC'), { ...draft, to: [] })
  const conflict = job(store, 'Draft a reply via personal@example.org.', 'action')
  assert.equal(planAction(conflict, generated, accounts, [incoming], 'UTC').type, 'draft_email')
})

test('new mail uses only an unambiguous sender in the address header or the sole connected sender', (t) => {
  const store = workspace(t)
  const plan = (text: string, accounts = [alternate, original]) =>
    planAction(job(store, text, 'action'), generated, accounts, [], 'UTC')
  const send = plan('Draft an email from WORK@example.org to kim@example.org saying “From personal@example.org”')
  assert.ok(send.type === 'send_email')
  assert.equal(send.connectorId, original.id)
  assert.deepEqual(send.to, ['kim@example.org'])
  assert.equal(plan('Email work@example.org saying “From personal@example.org”').type, 'draft_email')
  assert.equal(plan('Draft an email from work@example.org to kim@example.org', [alternate]).type, 'draft_email')
  assert.equal(
    plan('Draft an email from work@example.org or via personal@example.org to kim@example.org').type,
    'draft_email',
  )
})
