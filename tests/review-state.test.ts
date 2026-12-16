import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mainId, type Approval } from '../shared/app.ts'
import { appFixture, addChannel, idle } from './harness.ts'
import { listen } from '../server/app.ts'
import { enqueue } from '../server/intent.ts'
import { decide, prepare } from '../server/reviews.ts'
import { pendingFollowUps } from '../server/attention.ts'

test('one declined or removed draft leaves any other review actionable, editing Later restores input', async (t) => {
  const {
    store: s,
    worker,
    server,
  } = await appFixture(t, async function* () {
    yield JSON.stringify({ subject: 'Proposed date', to: [], body: 'Thursday' })
  })
  const url = await listen(server)
  const api = async (path: string, method: string, payload?: object) => {
    const res = await fetch(url + '/api/' + path, {
      method,
      headers: { Origin: url, 'X-OpenDawn': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    assert.ok(res.ok, path + ' got ' + res.status)
    if (res.status !== 204) return res.json() as Promise<Approval>
  }
  const draft = async (task?: string) => {
    const out = enqueue(s, { text: 'Draft an email to alex@example.com about Thursday.', channel: mainId, task })
    worker.kick()
    await idle(s)
    const msg = s.need('messages', out.id)
    const approval = s.need('approvals', msg.approval!)
    return { id: msg.id, task: msg.task!, approval }
  }
  const one = await draft()
  const two = await draft(one.task)
  const status = () => s.need('tasks', one.task).status
  await decide(s, worker.kit, one.approval.id, 'decline', one.approval.updatedAt)
  assert.equal(status(), 'input')
  const later = await decide(s, worker.kit, two.approval.id, 'later', two.approval.updatedAt)
  assert.equal(status(), 'later')
  const changed = await api('approvals/' + later.id, 'PUT', {
    updatedAt: later.updatedAt,
    action: { ...later.action, body: 'Friday' },
  })
  assert.equal(changed?.state, 'pending')
  assert.equal(status(), 'input')
  const three = await draft(one.task)
  await api('messages/' + two.id, 'DELETE')
  assert.equal(status(), 'input')
  await api('messages/' + three.id, 'DELETE')
  assert.equal(status(), 'done')
  assert.deepEqual(pendingFollowUps(s, Date.now() + 25 * 3600000, true), [])
})

test('archived actions never run and a confirmed result survives a later summary error', async (t) => {
  const { store: s, worker } = await appFixture(t)
  const kit = worker.kit
  const channel = addChannel(s)
  let invoked = 0
  kit.propose = (action) => ({
    id: randomUUID(),
    signature: 'fixture',
    createdAt: new Date().toISOString(),
    action,
    title: 'Test',
    preview: 'Call local fixture',
  })
  kit.executeApproved = async () => {
    invoked++
    // Simulate a failed secondary step after the provider confirms a change.
    s.patch('channels', channel.id, { archived: true })
    return { message: 'Called once', output: 'Test response' }
  }
  const proposal = prepare(s, kit, channel.id, undefined, {
    type: 'call_tool',
    connectorId: 'fixture',
    tool: 'example',
    args: {},
  })
  s.patch('channels', channel.id, { archived: true })
  const approve = () => decide(s, kit, proposal.id, 'approve', proposal.updatedAt)
  await assert.rejects(approve(), /Restore the channel/)
  assert.equal(invoked, 0)
  s.patch('channels', channel.id, { archived: false })
  assert.equal((await approve()).state, 'approved')
  const result = s.need('approvals', proposal.id)
  assert.equal(result.result?.message, 'Called once')
  assert.equal(result.result?.output, 'Test response')
  assert.equal(s.liveJobs().length, 0)
  assert.equal(
    s.all('messages').some((m) => m.text.includes('couldn’t start a summary')),
    true,
  )
  await assert.rejects(approve(), /request has changed/)
  assert.equal(invoked, 1)
})
