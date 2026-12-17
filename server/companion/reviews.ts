import { createHash, randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { Approval } from '../../shared/app.ts'
import type { DesktopMailReview, PhoneMail, PhoneMailGrant, PhoneMailReview } from '../../shared/companion.ts'
import { propose } from '../connectors/actions.ts'
import { validMailbox } from '../connectors/mail.ts'
import { ConnectionStore } from '../connectors/storage.ts'
import { decide } from '../reviews.ts'
import { checkStandingRules } from '../rules.ts'
import { AppError, type Store } from '../store.ts'
import type { Worker } from '../worker.ts'
import {
  allowedChannel,
  type Access,
  type Command,
  type mailGrant,
  type mailPreview,
  type mailRevoke,
} from './access.ts'
import { privateJob, privateMessage } from './work.ts'

const minute = 60_000
const unavailable = () =>
  new AppError('This review is no longer available. Check the draft on your computer.', 409)
type Selection = z.infer<typeof mailPreview>
type Reviewed = Selection & { card: string; stamp: string; expires: number }
type Permission = Reviewed &
  PhoneMailGrant & {
    at: number
    ticket?: { id: string; expires: number }
  }

// A remote decision cannot verify a live mailbox thread, a hidden discussion,
// a goal or private sources. Keep those on the desktop, including manual edits
// to a previously source-backed draft.
function context(s: Store, a: Approval, cardId?: string) {
  if (!cardId) {
    const rows = s.db
      .prepare("SELECT id FROM items WHERE kind='messages' AND json_extract(value,'$.approval')=? LIMIT 2")
      .all(a.id)
    if (rows.length !== 1) throw unavailable()
    cardId = String(rows[0].id)
  }
  // Resolve the same card by primary key after the first desktop preview.
  const card = s.need('messages', cardId)
  if (
    card.id !== cardId ||
    card.approval !== a.id ||
    card.channel !== a.channel ||
    card.task !== a.task ||
    card.role !== 'assistant' ||
    card.status !== 'done' ||
    card.goal ||
    card.artifact ||
    privateMessage(card, 'mail')
  )
    throw unavailable()
  const job = s.jobForMessage(card.id)
  if (!a.task && !job) return { card } // Created from the desktop mail editor.
  if (
    !a.task ||
    !job ||
    !job.input ||
    job.mode !== 'action' ||
    job.output !== card.id ||
    job.state !== 'finished' ||
    job.task !== a.task ||
    job.compose.channel !== a.channel ||
    job.compose.artifact ||
    job.scheduledBy ||
    job.chatMemory?.length ||
    privateJob(job, 'mail')
  )
    throw unavailable()
  const task = s.need('tasks', a.task)
  const input = s.need('messages', job.input)
  if (
    task.id !== a.task ||
    task.status !== 'input' ||
    task.channel !== a.channel ||
    task.goal ||
    task.finding ||
    task.coordination ||
    task.objective ||
    task.attachments?.length ||
    task.artifact ||
    task.kind ||
    task.sourceId ||
    task.routine ||
    input.id !== job.input ||
    input.task !== task.id ||
    input.channel !== task.channel ||
    input.role !== 'user' ||
    input.status !== 'done' ||
    input.goal ||
    input.artifact ||
    privateMessage(input) ||
    // A follow-up can add sources or a private thread without editing the
    // original card. Only delegate a standalone request and its one reply.
    s.db
      .prepare(
        "SELECT 1 FROM items WHERE kind='messages' AND id NOT IN (?,?) AND json_extract(value,'$.task')=? LIMIT 1",
      )
      .get(input.id, card.id, task.id) ||
    s.liveJobs().some((j) => j.task === task.id)
  )
    throw unavailable()
  return { card, task, job, input }
}

/** A grant exists only for a reviewed, signed, pending Gmail proposal. No
 * draft text, provider IDs, tickets or delegated authority are persisted here. */
export class PhoneReviews {
  private worker: Worker
  private access: Access
  private signatures?: ConnectionStore
  private previews = new Map<string, Reviewed & { review: string }>()
  private grants = new Map<string, Permission>()
  private running = new Set<Promise<unknown>>()

  constructor(worker: Worker, access: Access) {
    this.worker = worker
    this.access = access
  }

  private check(selection: Selection & { card?: string }) {
    const { id, device, approval, updatedAt } = selection
    const s = this.worker.store
    try {
      const { current, device: target } = this.access.find(device)
      const a = s.need('approvals', approval)
      if (
        current.id !== id ||
        a.id !== approval ||
        a.updatedAt !== updatedAt ||
        a.state !== 'pending' ||
        a.action.type !== 'send_email' ||
        'reply' in a.action ||
        Object.keys(a).some(
          (key) =>
            !['id', 'createdAt', 'updatedAt', 'channel', 'task', 'title', 'action', 'preview', 'state'].includes(
              key,
            ),
        )
      )
        throw unavailable()
      allowedChannel(s, current, a.channel)
      const channel = s.need('channels', a.channel)
      const { type, connectorId, to, cc, subject, body } = a.action
      const account = this.worker.kit.list().find((c) => c.id === connectorId)
      if (
        account?.kind !== 'google' ||
        validMailbox(account.name) !== account.name ||
        !account.google?.sendMail ||
        !account.google.services.includes('gmail') ||
        !account.actions.includes(type) ||
        body.length > 12000 ||
        !body.isWellFormed() ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]|\r(?!\n)/u.test(body)
      )
        throw unavailable()
      const signed = s.proposal(a.id)
      this.signatures ??= new ConnectionStore(s.db, s.dir)
      this.signatures.verify(signed)
      const canonical = propose(account, { type, connectorId, to, cc, subject, body })
      if (
        signed.title !== a.title ||
        signed.preview !== a.preview ||
        canonical.title !== a.title ||
        canonical.preview !== a.preview ||
        JSON.stringify(signed.action) !== JSON.stringify(a.action) ||
        JSON.stringify(canonical.action) !== JSON.stringify(a.action)
      )
        throw unavailable()
      checkStandingRules(s, a.action)
      const source = context(s, a, selection.card)
      const mail: PhoneMail = { from: account.name, to, cc: cc ?? [], subject, body }
      const stamp = createHash('sha256')
        .update(
          JSON.stringify([
            s.workspaceId,
            id,
            target.id,
            target.publicKey,
            a,
            signed,
            account,
            [channel.id, channel.createdAt, channel.parent, channel.title],
            source,
            mail,
          ]),
        )
        .digest('base64url')
      return { mail, stamp, channel: a.channel, card: source.card.id, expires: target.expires }
    } catch {
      // Never disclose rule text, provider responses or private context.
      throw unavailable()
    }
  }

  preview(input: Selection): DesktopMailReview {
    this.prune()
    if (this.grants.has(input.device) || [...this.grants.values()].some((g) => g.approval === input.approval))
      throw unavailable()
    const { mail, stamp, card, expires: pairedUntil } = this.check(input)
    const review = randomUUID(),
      expires = Math.min(pairedUntil, Date.now() + 2 * minute)
    this.previews.set(input.device, { ...input, review, expires, stamp, card })
    return { review, expires, mail }
  }

  allow({ id, device, review }: z.infer<typeof mailGrant>) {
    const pending = this.previews.get(device)
    if (!pending || pending.id !== id || pending.review !== review || pending.expires <= Date.now())
      throw unavailable()
    this.previews.delete(device)
    const { channel, stamp, expires } = this.check(pending)
    this.prune()
    if (
      stamp !== pending.stamp ||
      this.grants.has(device) ||
      [...this.grants.values()].some((g) => g.approval === pending.approval)
    )
      throw unavailable()
    const at = Date.now()
    for (const [phone, other] of this.previews)
      if (other.approval === pending.approval) this.previews.delete(phone)
    this.grants.set(device, {
      id,
      device,
      channel,
      stamp,
      at,
      approval: pending.approval,
      card: pending.card,
      updatedAt: pending.updatedAt,
      key: randomUUID(),
      expires: Math.min(at + 15 * minute, expires),
    })
  }

  revoke({ id, device, key }: z.infer<typeof mailRevoke>) {
    this.access.checked(id)
    if (this.grants.get(device)?.key !== key) throw unavailable()
    this.grants.delete(device)
  }

  private current(device: string) {
    const grant = this.grants.get(device)
    if (!grant) return
    try {
      if (grant.expires > Date.now()) {
        const { stamp, mail } = this.check(grant)
        if (stamp === grant.stamp) return { grant, mail }
      }
    } catch {
      /* Invalidate even if the original account or channel is restored. */
    }
    this.grants.delete(device)
  }

  status(device: string) {
    const active = this.current(device)
    if (!active) return
    const { key, channel, expires, approval, at } = active.grant
    return { summary: { key, channel, expires }, approval, at }
  }

  open(device: string, key: string): PhoneMailReview {
    const active = this.current(device)
    if (!active || active.grant.key !== key) throw unavailable()
    const { grant, mail } = active
    const expires = Math.min(grant.expires, Date.now() + 3 * minute)
    grant.ticket = { id: randomUUID(), expires }
    return { ticket: grant.ticket.id, expires, mail }
  }

  async act(device: string, input: Extract<Command, { type: 'decideMail' }>) {
    const active = this.current(device)
    if (
      !active ||
      active.grant.key !== input.key ||
      active.grant.ticket?.id !== input.ticket ||
      active.grant.ticket.expires <= Date.now()
    )
      throw unavailable()
    // No await between the final authorization, consumption and decide().
    // The standard decision path validates the revision and signed proposal,
    // applies current rules and durably claims the action before dispatch.
    this.grants.delete(device)
    const { approval, updatedAt } = active.grant
    const result = decide(this.worker.store, this.worker.kit, approval, input.decision, updatedAt)
    this.running.add(result)
    try {
      const response = await result
      if (response.state === 'approved' || response.state === 'declined') return { state: response.state }
      return { state: 'unconfirmed' }
    } catch {
      throw new AppError(
        'The decision could not be confirmed. Check the draft on your computer before retrying.',
        409,
      )
    } finally {
      this.running.delete(result)
    }
  }

  prune() {
    for (const [device, pending] of this.previews) if (pending.expires <= Date.now()) this.previews.delete(device)
    for (const device of this.grants.keys()) this.current(device)
  }

  clear(device?: string) {
    if (device) {
      this.previews.delete(device)
      this.grants.delete(device)
    } else {
      this.previews.clear()
      this.grants.clear()
    }
  }

  async drain() {
    await Promise.allSettled(this.running)
  }
}
