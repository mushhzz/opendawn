import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type {
  Connector,
  GmailInboxProposal,
  GmailInboxRequest,
  GmailInboxResult,
} from '../../shared/connectors.ts'
import { check, ConnectorError, readJson, request, singleLine, timeout } from './common.ts'
import { gmailItemURL, gmailLabels, type Google } from './google.ts'
import type { ConnectionStore } from './storage.ts'

const sourceId = z.string().min(1).max(16384)
const command = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('archive'), sourceId }).strict(),
  z.object({ operation: z.literal('restore'), sourceId, receipt: z.string().min(1).max(120) }).strict(),
])
const changed = 'This message has changed. Refresh Inbox and review it again.'
const unsure = 'OpenDawn couldn’t confirm the change. Check the message in Gmail before continuing.'
const lifetime = 10 * 60_000

function fresh(createdAt: string) {
  const age = Date.now() - Date.parse(createdAt)
  check(age >= 0 && age < lifetime, 'This Gmail review expired. Review the message again.', 'denied')
}

function summary(
  account: Connector,
  item: Awaited<ReturnType<Google['inboxMessage']>>,
  operation: GmailInboxRequest['operation'],
) {
  const archive = operation === 'archive'
  check(archive === item.inInbox, changed, 'denied')
  return {
    title: archive ? 'Archive in Gmail' : 'Restore to Gmail Inbox',
    preview: [
      'Gmail account: ' + account.name,
      'From: ' + item.from,
      'Subject: ' + item.title,
      'Received: ' + item.date,
      '',
      archive ? 'Remove this message from Inbox. It stays in All Mail.' : 'Move this message back to Inbox.',
      'Other messages in the conversation and read status stay unchanged.',
    ].join('\n'),
  }
}

/**
 * A separate, manually initiated review path. No parser, tool or chat model can supply label data.
 * The Inbox route first checks that this signed source was actually shown to the user.
 */
export class GmailInbox {
  readonly #store: ConnectionStore
  readonly #google: Google
  readonly #signal: (id: string, signal: AbortSignal) => AbortSignal
  constructor(store: ConnectionStore, google: Google, signal: (id: string, signal: AbortSignal) => AbortSignal) {
    this.#store = store
    this.#google = google
    this.#signal = signal
  }

  #target(source: string, signal?: AbortSignal) {
    const [id, kind, key] = this.#store.parseId(source)
    const account = this.#store.get(id)
    check(
      kind === 'mail' &&
        account.kind === 'google' &&
        account.sources.includes('mail') &&
        account.google?.services.includes('gmail'),
      'Choose a Gmail message shown in Inbox.',
      'denied',
    )
    check(
      account.google?.modifyInbox === true,
      'Enable reviewed archive and restore in the Gmail plugin first.',
      'denied',
    )
    const active = this.#signal(id, timeout(25_000, signal))
    active.throwIfAborted()
    return { account, key, active }
  }

  async propose(input: GmailInboxRequest, signal?: AbortSignal): Promise<GmailInboxProposal> {
    const parsed = command.safeParse(input)
    check(parsed.success, 'Choose one Gmail message to archive or restore.', 'denied')
    const { sourceId, operation } = parsed.data
    const { account, key, active } = this.#target(sourceId, signal)
    const restore =
      parsed.data.operation === 'restore' ? this.#store.archivedRevision(sourceId, parsed.data.receipt) : undefined
    const item = await this.#google.inboxMessage(account, key, active)
    active.throwIfAborted()
    if (restore) check(restore === item.historyId, changed, 'denied')
    const action: GmailInboxProposal['action'] = {
      type: 'gmail_inbox',
      operation,
      connectorId: account.id,
      sourceId,
      historyId: item.historyId,
    }
    const details = summary(account, item, operation)
    this.#store.inboxClaimKey(action)
    const proposal = { id: randomUUID(), createdAt: new Date().toISOString(), ...details, action }
    return { ...proposal, signature: this.#store.signInbox(proposal) }
  }

  async executeApproved(
    input: GmailInboxProposal,
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<GmailInboxResult> {
    const proposal = structuredClone(input)
    this.#store.verifyInbox(proposal)
    fresh(proposal.createdAt)
    const approval = singleLine(approvalId, 256, 'approval id')
    const { action } = proposal
    const { account, key, active } = this.#target(action.sourceId, signal)
    check(action.connectorId === account.id && action.type === 'gmail_inbox', changed, 'denied')
    const claim = this.#store.inboxClaimKey(action)
    const current = await this.#google.inboxMessage(account, key, active)
    const verified = summary(account, current, action.operation)
    check(
      action.historyId === current.historyId &&
        verified.title === proposal.title &&
        verified.preview === proposal.preview,
      changed,
      'denied',
    )
    const token = await this.#google.auth.accessToken(account, active)
    active.throwIfAborted()
    fresh(proposal.createdAt)
    const archive = action.operation === 'archive'
    // A single durable reservation covers concurrent cards for this same message revision.
    this.#store.claim(claim, approval)
    try {
      // Do not use a retrying transport for the mutation, even for an expired credential.
      const result = await readJson(
        await request(
          gmailItemURL(key) + '/modify',
          {
            method: 'POST',
            signal: active,
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify(archive ? { removeLabelIds: ['INBOX'] } : { addLabelIds: ['INBOX'] }),
          },
          'Gmail',
        ),
        256 * 1024,
      )
      check(result.id === key && !result.error, unsure, 'provider')
      // A sparse response may lack historyId or omit an empty array of labels. Confirm with a GET only.
      const after =
        result.historyId === undefined || result.labelIds === undefined
          ? await this.#google.inboxMessage(account, key, active)
          : gmailLabels(result, key)
      active.throwIfAborted()
      check(after.inInbox === !archive && BigInt(after.historyId) > BigInt(action.historyId), unsure, 'provider')
      const status: GmailInboxResult = archive
        ? {
            message: 'Archived one message in Gmail.',
            receipt: this.#store.restoreReceipt(action.sourceId, after.historyId),
          }
        : { message: 'Restored one message to Gmail Inbox.' }
      this.#store.settle(claim, 'succeeded')
      return status
    } catch {
      this.#store.settle(claim, 'failed')
      throw new ConnectorError(unsure, 'provider')
    }
  }
}
