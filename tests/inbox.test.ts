import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Inbox, classifyMail, forBrief } from '../server/inbox.ts'
import type {
  Connector,
  GmailInboxRequest,
  GmailInboxProposal,
  GmailInboxResult,
  SourceItem,
} from '../shared/connectors.ts'
import { mainId } from '../shared/app.ts'
import { workspace, appFixture, idle } from './harness.ts'
import { inboxExamples } from '../server/workspace.ts'
import { enqueue } from '../server/intent.ts'
import { citation } from '../server/context.ts'
import { readEvidence } from '../server/proactive/evidence.ts'

const account: Connector = {
  kind: 'google',
  id: 'local-account',
  name: 'Sample account',
  createdAt: new Date().toISOString(),
  google: { services: ['gmail'], modifyInbox: true },
  sources: ['mail'],
  actions: [],
}
const mail: SourceItem = {
  id: 'source-1',
  connectorId: account.id,
  source: 'My inbox',
  title: 'Can you confirm the booking?',
  kind: 'mail',
  from: 'Sam <sam@example.org>',
  snippet: 'Please confirm the room size.',
  date: '2026-12-14T23:00:00Z',
  inInbox: true,
}

function service() {
  const proposals: GmailInboxRequest[] = []
  const approved: GmailInboxProposal[] = []
  let messages = [mail]
  let connected = true
  const source = {
    list: () => (connected ? [account] : []),
    recent: async () => ({ items: messages, errors: [], truncated: false }),
    proposeGmailInbox: async (input: GmailInboxRequest): Promise<GmailInboxProposal> => {
      proposals.push(input)
      return {
        id: randomUUID(),
        signature: 'PRIVATE_PROOF',
        createdAt: new Date().toISOString(),
        action: {
          type: 'gmail_inbox',
          connectorId: account.id,
          sourceId: input.sourceId,
          operation: input.operation,
          historyId: 'private-revision',
        },
        title: 'Gmail confirmation',
        preview: mail.title,
      }
    },
    executeGmailInboxApproved: async (input: GmailInboxProposal): Promise<GmailInboxResult> => {
      approved.push(input)
      assert.equal(input.signature, 'PRIVATE_PROOF')
      if (input.action.operation === 'archive') {
        messages = []
        return { message: 'Archived one message.', receipt: 'PRIVATE_RECEIPT' }
      }
      messages = [mail]
      return { message: 'Restored one message.' }
    },
  }
  return {
    proposals,
    approved,
    source,
    disconnect: () => {
      connected = false
    },
  }
}

test('local grouping keeps urgent or ambiguous messages out of the automated updates category', () => {
  for (const title of [
    'Invitation to the launch',
    'Deadline today',
    'Invoice ready',
    'Please verify your password',
    'Payment due Thursday',
  ]) {
    assert.equal(
      classifyMail({ ...mail, title, from: 'no-reply@example.org', snippet: 'Unsubscribe here' }).group,
      'attention',
    )
  }
  assert.equal(classifyMail({ ...mail, title: 'Weekly digest', snippet: 'Read the newsletter' }).group, 'updates')
  assert.equal(classifyMail({ ...mail, title: 'A quick note', snippet: 'Enjoyed the walk.' }).group, 'other')
  assert.equal(classifyMail(mail).group, 'attention')
})

test('Done affects only the matching version in briefs and can be reversed without a Gmail call', async (t) => {
  const store = workspace(t)
  const { source, proposals, approved } = service()
  const inbox = new Inbox(store, source)
  const entry = (await inbox.list()).rows[0]
  assert.equal(entry.gmail, 'archive')
  assert.throws(() => inbox.mark([entry.key, randomUUID()], true))
  assert.deepEqual(forBrief(store, [mail]), [mail])
  inbox.mark([entry.key], true)
  assert.throws(() => inbox.mark([entry.key], true))
  assert.deepEqual(forBrief(store, [mail]), [])
  const changed = { ...mail, snippet: 'The booking has changed.' }
  assert.deepEqual(forBrief(store, [changed]), [changed])
  const restarted = new Inbox(store, source)
  const row = (await restarted.list()).rows[0]
  assert.equal(row.done, true)
  restarted.mark([row.key], false)
  assert.deepEqual(forBrief(store, [mail]), [mail])
  assert.deepEqual(proposals, [])
  assert.deepEqual(approved, [])
})

test('Done also protects shortened citations before and during a grouped draft read', async (t) => {
  const { store, worker } = await appFixture(t)
  const long = { ...mail, snippet: 'Please confirm   the booking.\n'.repeat(26) }
  const { source } = service()
  source.recent = async () => ({ items: [long], errors: [], truncated: false })
  worker.kit.list = source.list
  const inbox = new Inbox(store, source)
  const entry = (await inbox.list()).rows[0]
  const refs = [citation(long)]
  const read = () => readEvidence(store, worker.kit, refs, new AbortController().signal, Date.now())
  assert.equal(refs[0].snippet.length, 320)
  let count = 0
  worker.kit.detail = async () => {
    count++
    inbox.mark([entry.key], true)
    // Full MIME reads and list snippets can differ.
    return { ...long, snippet: 'Excerpt from the decoded message.' }
  }
  await assert.rejects(read(), /changed or is unavailable/)
  await assert.rejects(read(), /changed or is unavailable/)
  assert.equal(count, 1)
  assert.deepEqual(forBrief(store, [long]), [])
  const revised = { ...long, snippet: long.snippet + 'New text after the cutoff.' }
  assert.deepEqual(forBrief(store, [revised]), [revised])
  assert.deepEqual(forBrief(store, [{ ...long, connectorId: 'different' }]).length, 1)
})

test('only rows from an active view can be reviewed and each approval is private and single-use', async (t) => {
  const store = workspace(t)
  const { source, proposals, approved, disconnect } = service()
  const inbox = new Inbox(store, source)
  await assert.rejects(inbox.review(mail.id, 'archive'))
  const row = (await inbox.list()).rows[0]
  await assert.rejects(inbox.review(row.key, 'restore'))
  const cancelled = await inbox.review(row.key, 'archive')
  inbox.cancel(cancelled.id)
  await assert.rejects(inbox.approve(cancelled.id))
  assert.equal(approved.length, 0)
  const first = await inbox.review(row.key, 'archive')
  const second = await inbox.review(row.key, 'archive')
  assert.doesNotMatch(JSON.stringify(first), /PROOF|historyId|revision|signature/)
  const sending = inbox.approve(first.id)
  assert.throws(() => inbox.clear())
  await assert.rejects(inbox.approve(first.id))
  assert.deepEqual(await sending, { message: 'Archived one message.' })
  await assert.rejects(inbox.approve(second.id))
  assert.equal(approved.length, 1)
  const resumed = new Inbox(store, source)
  const archive = (await resumed.list()).rows[0]
  assert.equal(archive.gmail, 'restore')
  assert.doesNotMatch(JSON.stringify(archive), /PRIVATE_RECEIPT/)
  assert.throws(() => resumed.mark([archive.key], false))
  await assert.rejects(resumed.review(archive.key, 'archive'))
  const restore = await resumed.review(archive.key, 'restore')
  assert.deepEqual(proposals.at(-1), { operation: 'restore', sourceId: mail.id, receipt: 'PRIVATE_RECEIPT' })
  assert.deepEqual(await resumed.approve(restore.id), { message: 'Restored one message.' })
  const reopened = (await resumed.list()).rows[0]
  assert.equal(reopened.done, false)
  assert.equal(approved.length, 2)
  disconnect()
  await assert.rejects(resumed.review(reopened.key, 'archive'))
  resumed.clear(account.id)
  await assert.rejects(resumed.approve(restore.id))
})

test('a failed confirmation is consumed even if the provider did not report a result', async (t) => {
  const store = workspace(t)
  const { source } = service()
  let attempts = 0
  source.executeGmailInboxApproved = async () => {
    attempts++
    throw Error('Unknown outcome')
  }
  const inbox = new Inbox(store, source)
  const row = (await inbox.list()).rows[0]
  const review = await inbox.review(row.key, 'archive')
  await assert.rejects(inbox.approve(review.id), /Unknown outcome/)
  await assert.rejects(inbox.approve(review.id), /fresh review/)
  assert.equal(attempts, 1)
  assert.equal((await inbox.list()).rows[0].done, false)
})

test('real local EML stays searchable after triage while the brief skips it', async (t) => {
  const { worker, store: s } = await appFixture(t)
  inboxExamples(worker)
  const inbox = new Inbox(s, worker.kit)
  const view = await inbox.list()
  assert.equal(view.rows.length, 1)
  assert.equal(view.rows[0].gmail, undefined)
  await assert.rejects(inbox.review(view.rows[0].key, 'archive'))
  inbox.mark([view.rows[0].key], true)
  const output = enqueue(s, { channel: mainId, text: 'Give me my morning brief.' })
  worker.kick()
  await idle(s)
  const brief = s.need('messages', output.id)
  assert.equal(brief.status, 'done')
  assert.ok(brief.sources?.length)
  assert.ok(!brief.sources?.some((v) => v.kind === 'mail'))
  const match = await worker.kit.search('venue', { kind: 'mail' })
  assert.equal(match.items[0].title, view.rows[0].title)
  assert.equal(s.all('approvals').length, 0)
})

test('Done rotates the handle without another provider read and reappearing Gmail messages can be triaged', async (t) => {
  const store = workspace(t)
  const { source, approved } = service()
  let count = 0
  const read = source.recent
  source.recent = async () => {
    count++
    return read()
  }
  const inbox = new Inbox(store, source)
  const initial = (await inbox.list()).rows[0]
  const next = inbox.mark([initial.key], true).keysByPrevious[initial.key]
  assert.notEqual(next, initial.key)
  assert.throws(() => inbox.mark([initial.key], false))
  const final = inbox.mark([next], false).keysByPrevious[next]
  assert.equal(count, 1)
  const review = await inbox.review(final, 'archive')
  const started = Date.now()
  await inbox.approve(review.id)
  assert.equal(approved.length, 1)
  // A stale INBOX result must not revive this item in a brief already in progress.
  assert.deepEqual(forBrief(store, [mail], started), [])
  assert.deepEqual(forBrief(store, [mail], Date.now() + 1), [mail])
  source.recent = async () => ({ items: [mail], errors: [], truncated: false })
  const restored = (await inbox.list()).rows[0]
  assert.deepEqual(forBrief(store, [mail]), [mail])
  inbox.mark([restored.key], true)
  assert.deepEqual(forBrief(store, [mail]), [])
  assert.equal(approved.length, 1)
})
