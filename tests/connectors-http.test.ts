import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { application, listen } from '../server/app.ts'
import { mainId, type Approval, type Message, type Workspace } from '../shared/app.ts'
import type { Connector, SearchResult, SourceItem } from '../shared/connectors.ts'
import type { ModelRequest } from '../shared/providers.ts'

test('connected examples feed an actual brief and edited approval survives an HTTP server restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'opendawn-connectors-http-'))
  const calls: ModelRequest[] = []
  const start = () =>
    application({
      dir,
      worker: false,
      stream: async function* (request) {
        calls.push(request)
        if (request.responseFormat === 'json')
          yield JSON.stringify({ filename: 'brief.md', content: 'First draft' })
        else yield 'Review the venue quote.'
      },
    })
  let app = await start()
  t.after(async () => {
    try {
      await app.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  let base = await listen(app.server)
  async function api<T>(path: string, method = 'GET', body?: unknown, status = 200): Promise<T> {
    const response = await fetch(base + '/api/' + path, {
      method,
      headers: { 'x-opendawn': '1', Origin: base, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    assert.equal(response.status, status, text)
    return JSON.parse(text || 'null')
  }
  async function completed(output: Message) {
    for (let attempt = 0; attempt < 250; attempt++) {
      const current = (await api<Workspace>('state')).messages.find((m) => m.id === output.id)
      if (current?.status === 'done') return current
      if (current?.status === 'error') assert.fail(current.error)
      await wait(20)
    }
    assert.fail('The local request did not finish.')
  }
  const initial = await api<Workspace>('state')
  const inbox = initial.connectors.find((c) => c.builtin === 'inbox')!
  assert.equal(inbox.path, initial.options.inboxPath)
  const examples = await api<Connector>('connectors/folder', 'POST', { builtin: 'examples' })
  const found = await api<SearchResult>('sources', 'POST', { connectorId: examples.id, query: 'workshop' })
  assert.deepEqual(found.items.map((item) => item.kind).sort(), ['event', 'file', 'mail'])
  const email = found.items.find((item) => item.kind === 'mail')!
  const detail = await api<SourceItem>('sources/detail', 'POST', { id: email.id })
  assert.match(detail.body!, /catering/)
  const brief = await completed(
    await api<Message>('messages', 'POST', { channel: mainId, text: 'Morning brief', intent: 'brief' }),
  )
  assert.ok(brief.sources?.some((item) => item.id === email.id))
  assert.match(brief.text, /workshop/i)
  assert.match(JSON.stringify(calls[0].messages), /catering/)
  assert.ok(!JSON.stringify(calls[0].messages).includes(examples.path!))
  const pending = await completed(
    await api<Message>('messages', 'POST', {
      channel: mainId,
      intent: 'file',
      text: 'Save brief.md to my local inbox.',
    }),
  )
  const approval = (await api<Workspace>('state')).approvals.find((item) => item.id === pending.approval)!
  assert.equal(approval.state, 'pending')
  assert.equal(approval.action.type, 'create_file')
  const target = join(inbox.path!, 'brief.md')
  assert.equal(existsSync(target), false)
  const edited = await api<Approval>('approvals/' + approval.id, 'PUT', {
    updatedAt: approval.updatedAt,
    action: { ...approval.action, content: 'Reviewed version' },
  })
  assert.ok(!Object.hasOwn(edited, 'signature'))
  await app.close()
  app = await start()
  base = await listen(app.server)
  const decide = 'approvals/' + approval.id + '/decide'
  await api(decide, 'POST', { updatedAt: approval.updatedAt, decision: 'approve' }, 409)
  assert.equal(existsSync(target), false)
  const done = await api<Approval>(decide, 'POST', { updatedAt: edited.updatedAt, decision: 'approve' })
  assert.equal(done.state, 'approved')
  assert.equal(readFileSync(target, 'utf8'), 'Reviewed version')
  await api(decide, 'POST', { updatedAt: edited.updatedAt, decision: 'approve' }, 409)
  await api('connectors/' + examples.id, 'DELETE', undefined, 204)
  await api('sources/detail', 'POST', { id: email.id }, 400)
  const final = await api<SearchResult>('sources', 'POST', { query: 'Reviewed' })
  assert.equal(final.items[0]?.connectorId, inbox.id)
  assert.equal(final.items[0]?.path, 'brief.md')
})
