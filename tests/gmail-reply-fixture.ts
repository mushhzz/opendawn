import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { Connectors } from '../server/connectors/index.ts'
import { ConnectionStore } from '../server/connectors/storage.ts'
import { planAction, prepare } from '../server/reviews.ts'
import { mainId } from '../shared/app.ts'
import type { Connector, SourceItem } from '../shared/connectors.ts'
import { job, workspace } from './harness.ts'

export const gmail = '/gmail/v1/users/me/'
export const subject = 'Décision  🌿'
export const received = '1797430000000'
export const sender = 'person+sales@example.org'
export const headers = [
  'From: "Team fake@example.org" <' + sender + '>',
  'To: owner@example.org',
  'Subject: =?UTF-8?B?' + Buffer.from(subject).toString('base64') + '?=',
  'Message-ID: <original.123@sender.example>',
  'References: <root@first.example>\r\n\t<second@second.example>',
]

export function rawMessage(lines = headers, text = 'Private original body') {
  return Buffer.from([...lines, '', text].join('\r\n')).toString('base64url')
}

export function threadRow(id: string, offset: number, labelIds: string[] = ['INBOX']) {
  return {
    id,
    threadId: 'thread_A',
    internalDate: String(Number(received) + offset),
    labelIds,
    snippet: 'Short &amp; clear ' + id,
    payload: {
      headers: [
        { name: 'Subject', value: 'Original topic' },
        { name: 'From', value: 'Sales <' + sender + '>' },
        { name: 'To', value: 'owner@example.org' },
      ],
    },
  }
}

/** No route can fall through to the network. The real SQLite connector store signs the
 * source and each proposal in a disposable workspace using synthetic credentials only. */
export function gmailFixture(t: TestContext, store = workspace(t)) {
  return gmailInStore(store, t.mock)
}

export function gmailInStore(store: ReturnType<typeof workspace>, tracker: TestContext['mock']) {
  const records = new ConnectionStore(store.db, store.dir)
  const kit = new Connectors(store.db, store.dir)
  const account: Connector = {
    id: 'account-original',
    kind: 'google',
    name: 'owner@example.org',
    createdAt: '2026-12-01',
    sources: ['mail'],
    actions: ['send_email'],
    google: { services: ['gmail'], sendMail: true },
  }
  const insert = (value: Connector, replaceId?: string) =>
    records.insert(
      value,
      {
        kind: 'google',
        sub: 'synthetic',
        accessToken: 'fixture',
        refreshToken: 'unused',
        expires: Date.now() + 3600000,
      },
      replaceId,
    )
  insert(account)
  const signed = (key: string, connectorId = account.id, kind: SourceItem['kind'] = 'mail') =>
    records.itemId({ id: key, kind, connectorId, source: '', title: '', date: '', snippet: '' })
  const original = threadRow('incoming', 0)
  const state = {
    profile: account.name,
    original: { ...original, raw: rawMessage() },
    otherMessages: new Map<string, typeof original & { raw: string }>(),
    threadId: original.threadId,
    rows: [original],
    status: 200,
    beforeThread: () => {},
    receipt: (): Response => Response.json({ id: 'sent-id', threadId: original.threadId }),
  }
  const calls: { method: string; url: URL }[] = []
  const sends: { raw: string; threadId: string }[] = []
  tracker.method(globalThis, 'fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    assert.equal(url.origin, 'https://gmail.googleapis.com')
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture')
    const method = init.method || 'GET'
    calls.push({ method, url })
    if (url.pathname === gmail + 'messages/send' && method === 'POST') {
      sends.push(JSON.parse(String(init.body)))
      return state.receipt()
    }
    assert.equal(method, 'GET')
    if (state.status !== 200) return Response.json({ error: 'private error' }, { status: state.status })
    if (url.pathname === gmail + 'profile') return Response.json({ emailAddress: state.profile })
    if (url.pathname.startsWith(gmail + 'messages/')) {
      const id = url.pathname.slice((gmail + 'messages/').length)
      return Response.json(state.otherMessages.get(id) ?? state.original)
    }
    if (url.pathname.startsWith(gmail + 'threads/')) {
      state.beforeThread()
      return Response.json({ id: state.threadId, messages: state.rows })
    }
    throw new Error('Unexpected URL')
  })
  const sourceId = signed(original.id)
  const plan = (source: SourceItem, text = 'Draft a reply to this email.', list = kit.list()) =>
    planAction(
      job(store, text, 'action', { sourceId: source.id, intent: 'email' }),
      JSON.stringify({
        body: 'Reviewed body',
        subject: 'Invented subject',
        to: ['wrong@example.net'],
        cc: ['wrong@example.net'],
        reply: { sourceId: 'fake', threadId: 'fake' },
        connectorId: 'other',
        messageId: '<spoof@example.net>',
      }),
      list,
      [source],
      'UTC',
    )
  const review = async () => prepare(store, kit, mainId, undefined, plan(await kit.detail(sourceId)))
  return { store, records, kit, account, insert, signed, original, state, calls, sends, sourceId, plan, review }
}
