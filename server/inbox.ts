import { createHash, randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import type { GmailInboxProposal, SourceItem } from '../shared/connectors.ts'
import type { InboxGroup, InboxReview, InboxRow, InboxView } from '../shared/inbox.ts'
import type { Connectors } from './connectors/index.ts'
import { Store, AppError, short } from './store.ts'
import { observeWatches } from './watches/engine.ts'

const dataKey = 'inbox:resolved'
const freshness = 10 * 60 * 1000
type MailService = Pick<Connectors, 'list' | 'recent' | 'proposeGmailInbox' | 'executeGmailInboxApproved'>
interface Saved {
  sourceId: string
  connectorId: string
  stamp: string
  excerpt?: string
  at: number
  gmail?: { receipt: string; title: string; from: string; date: string }
}
interface Shown {
  row: InboxRow
  stamp: string
  excerpt?: string
  connectorId: string
  expires: number
}
const fingerprint = (m: SourceItem) =>
  createHash('sha256')
    .update(JSON.stringify([m.connectorId, m.id, m.title, m.from, m.date, m.snippet]))
    .digest('hex')
function saved(s: Store) {
  return s.getMeta<Saved[]>(dataKey, [])
}
function latest(s: Store) {
  return new Map(saved(s).map((v) => [v.sourceId, v]))
}

/** Marking a message done only affects unsolicited summaries. Explicit source
 * search, the email itself and outstanding approval decisions are untouched. */
export function forBrief(s: Store, items: SourceItem[], readStartedAt = Infinity, citations = false) {
  const resolved = latest(s)
  return items.filter((m) => {
    const record = resolved.get(m.id)
    if (m.kind !== 'mail' || !record || m.connectorId !== record.connectorId) return true
    // A cached INBOX label predating our archive is not proof of a restore.
    if (record.gmail && record.at >= readStartedAt) return false
    // A message restored elsewhere belongs in the next brief again.
    if (record.gmail && m.inInbox === true) return true
    // A stored task citation has only 320 normalized characters. Older
    // resolutions have no excerpt digest, so require a fresh full-size row.
    if (citations && (!record.excerpt || record.excerpt === fingerprint(m))) return false
    return record.stamp !== fingerprint(m)
  })
}

export function classifyMail(message: Pick<SourceItem, 'title' | 'from' | 'snippet'>): {
  group: InboxGroup
  reason: string
} {
  const line = message.title + ' ' + message.snippet
  // Favor false positives for attention. These hints never select an archive
  // action, approve a draft or authorize a model call.
  if (
    /\b(?:urgent|overdue|cancelled|canceled|invitation|security|verify|approval|action required|expires?|deadline|due|password|invoice|payment|fraud|warning|alert|tomorrow|today)\b/i.test(
      line,
    )
  )
    return { group: 'attention', reason: 'Time-sensitive or important wording' }
  if (
    /\b(?:newsletter|unsubscribe|manage preferences|weekly digest|news digest|mailing list|view in (?:your )?browser|special offer|promo code|sale ends)\b/i.test(
      line,
    )
  )
    return { group: 'updates', reason: 'Possible newsletter or promotion' }
  if (
    /\?|\b(?:please|can you|could you|reply|confirm|invitation|reschedul\w+|let me know|following up|waiting for|i need)\b/i.test(
      line,
    )
  )
    return { group: 'attention', reason: 'Possible question or request' }
  if (/(?:no[._-]?reply|notification|updates?)@/i.test(message.from || ''))
    return { group: 'updates', reason: 'Automated sender' }
  return { group: 'other', reason: 'Other recent mail' }
}

export class Inbox {
  private store: Store
  private kit: MailService
  private visible = new Map<string, Shown>()
  private reviews = new Map<string, { proposal: GmailInboxProposal; shown: Shown; expires: number }>()
  private running = false
  private generation = 0

  constructor(store: Store, kit: MailService) {
    this.store = store
    this.kit = kit
  }

  private prune() {
    const now = Date.now()
    for (const [id, row] of this.visible) if (row.expires <= now) this.visible.delete(id)
    for (const [id, row] of this.reviews) if (row.expires <= now) this.reviews.delete(id)
    while (this.visible.size > 500) this.visible.delete(this.visible.keys().next().value!)
    while (this.reviews.size > 40) this.reviews.delete(this.reviews.keys().next().value!)
  }

  guard() {
    if (this.running) throw new AppError('Wait for the current mailbox update to finish.', 409)
  }
  clear(connector?: string) {
    this.guard()
    this.generation++
    this.visible.clear()
    this.reviews.clear()
    if (connector) {
      const prior = saved(this.store)
      const next = prior.filter((r) => r.connectorId !== connector)
      if (next.length !== prior.length) this.store.meta(dataKey, next)
    }
  }
  async list(): Promise<InboxView> {
    this.guard()
    this.prune()
    const generation = this.generation
    const result = await this.kit.recent({
      kind: 'mail',
      timeZone: this.store.settings.timezone,
      limit: 40,
      signal: AbortSignal.timeout(30000),
    })
    if (generation !== this.generation) throw new AppError('Your inbox changed. Refresh to continue.', 409)
    observeWatches(this.store, result.items)
    const accounts = new Map(this.kit.list().map((c) => [c.id, c]))
    const prior = latest(this.store)
    const rows: InboxRow[] = []
    const keep = (row: InboxRow, stamp: string, connectorId: string, excerpt?: string) => {
      this.visible.set(row.key, { row, stamp, connectorId, excerpt, expires: Date.now() + freshness })
      rows.push(row)
    }
    for (const source of result.items) {
      const account = accounts.get(source.connectorId)
      if (!account || source.kind !== 'mail' || source.inInbox === false) continue
      const stamp = fingerprint(source)
      const record = prior.get(source.id)
      const done = !!record && !record.gmail && record.stamp === stamp
      const gmail =
        account.kind === 'google' && account.google?.modifyInbox && source.inInbox
          ? ('archive' as const)
          : undefined
      keep(
        {
          key: randomUUID(),
          sourceId: source.id,
          source: source.source,
          from: source.from || '',
          date: source.date,
          title: short(source.title, 350),
          snippet: short(source.snippet, 700),
          ...classifyMail(source),
          done,
          gmail,
        },
        stamp,
        source.connectorId,
        fingerprint({ ...source, snippet: short(source.snippet, 320) }),
      )
      prior.delete(source.id)
    }
    for (const item of [...prior.values()].reverse()) {
      const account = accounts.get(item.connectorId)
      if (!item.gmail || !account?.google?.modifyInbox) continue
      const { title, from, date } = item.gmail
      keep(
        {
          key: randomUUID(),
          sourceId: item.sourceId,
          source: account.name,
          title,
          from,
          date,
          group: 'other',
          reason: 'Archived in Gmail',
          snippet: '',
          done: true,
          gmail: 'restore',
        },
        item.stamp,
        item.connectorId,
      )
      if (rows.length >= 100) break
    }
    const order = { attention: 0, other: 1, updates: 2 }
    rows.sort(
      (a, b) =>
        Number(a.done) - Number(b.done) ||
        order[a.group] - order[b.group] ||
        Date.parse(b.date) - Date.parse(a.date),
    )
    return { rows, partial: result.truncated || rows.length >= 100, errors: result.errors.map((e) => e.message) }
  }
  private row(key: string) {
    this.prune()
    const entry = this.visible.get(key)
    if (!entry || !this.kit.list().some((c) => c.id === entry.connectorId))
      throw new AppError('This inbox view has expired. Refresh it and choose the message again.', 409)
    return entry
  }
  private invalidate(sourceId: string) {
    for (const [key, entry] of this.visible) if (entry.row.sourceId === sourceId) this.visible.delete(key)
    for (const [id, entry] of this.reviews) if (entry.shown.row.sourceId === sourceId) this.reviews.delete(id)
  }
  mark(keys: string[], done: boolean) {
    this.guard()
    const entries = [...new Set(keys)].map((key) => this.row(key))
    const state = latest(this.store)
    for (const { row, stamp, connectorId, excerpt } of entries) {
      const saved = state.get(row.sourceId)
      if (
        row.gmail === 'restore' ||
        (saved?.gmail && row.gmail !== 'archive') ||
        row.done === done ||
        (!done && saved?.stamp !== stamp)
      )
        throw new AppError('This email changed. Refresh your inbox and try again.', 409)
      if (done) state.set(row.sourceId, { sourceId: row.sourceId, connectorId, stamp, excerpt, at: Date.now() })
      else state.delete(row.sourceId)
    }
    const all = [...state.values()]
    this.store.meta(dataKey, [...all.filter((r) => !r.gmail).slice(-2000), ...all.filter((r) => r.gmail)])
    for (const { row } of entries) this.invalidate(row.sourceId)
    // Rotate only the changed handles, with their existing expiry. Reopening
    // a local Done row must not require a fresh read of the mailbox.
    const keysByPrevious = Object.fromEntries(
      entries.map((entry) => {
        const key = randomUUID()
        this.visible.set(key, { ...entry, row: { ...entry.row, key, done } })
        return [entry.row.key, key]
      }),
    )
    return { count: entries.length, keysByPrevious }
  }
  async review(key: string, operation: InboxReview['operation']): Promise<InboxReview> {
    this.guard()
    const shown = this.row(key)
    if (shown.row.gmail !== operation)
      throw new AppError('This mailbox action is unavailable. Check Gmail permissions in Plugins.')
    const sourceId = shown.row.sourceId
    const receipt = latest(this.store).get(sourceId)?.gmail?.receipt
    if (operation === 'restore' && !receipt)
      throw new AppError('No current archive receipt. Restore the email in Gmail.', 409)
    const proposal = await this.kit.proposeGmailInbox(
      operation === 'archive' ? { operation, sourceId } : { operation, sourceId, receipt: receipt! },
      AbortSignal.timeout(30000),
    )
    if (
      this.row(key) !== shown ||
      proposal.action.connectorId !== shown.connectorId ||
      proposal.action.operation !== operation ||
      proposal.action.sourceId !== sourceId
    )
      throw new AppError('Your inbox changed. Refresh it before reviewing this email.', 409)
    const { id, title, preview } = proposal
    this.reviews.set(id, { proposal, shown, expires: Date.now() + freshness })
    return { id, title, preview, operation }
  }
  cancel(id: string) {
    this.reviews.delete(id)
  }
  async approve(id: string) {
    this.guard()
    this.prune()
    const review = this.reviews.get(id)
    if (!review) throw new AppError('Request a fresh review before changing this mailbox.', 409)
    const {
      proposal,
      shown: { connectorId, row, stamp, excerpt },
    } = review
    this.running = true
    this.generation++
    this.invalidate(row.sourceId)
    try {
      const result = await this.kit.executeGmailInboxApproved(proposal, randomUUID(), AbortSignal.timeout(45000))
      const state = latest(this.store)
      if (proposal.action.operation === 'archive') {
        if (!result.receipt) throw new AppError('Check Gmail to confirm this change before trying again.')
        state.set(row.sourceId, {
          sourceId: row.sourceId,
          connectorId,
          stamp,
          excerpt,
          at: Date.now(),
          gmail: { receipt: result.receipt, title: row.title, from: row.from, date: row.date },
        })
      } else state.delete(row.sourceId)
      this.store.meta(dataKey, [...state.values()])
      return { message: result.message }
    } finally {
      this.running = false
    }
  }
}

export function inboxRouter(inbox: Inbox) {
  const api = Router()
  const key = z.string().uuid()
  api.post('/', async (_req, res) => {
    res.json(await inbox.list())
  })
  api.post('/mark', (req, res) => {
    const { keys, done } = z
      .object({ keys: z.array(key).min(1).max(40), done: z.boolean() })
      .strict()
      .parse(req.body)
    res.json(inbox.mark(keys, done))
  })
  api.post('/review', async (req, res) => {
    const value = z
      .object({ key, operation: z.enum(['archive', 'restore']) })
      .strict()
      .parse(req.body)
    res.json(await inbox.review(value.key, value.operation))
  })
  api.post('/decide', async (req, res) => {
    const { id, approve } = z.object({ id: key, approve: z.boolean() }).strict().parse(req.body)
    if (!approve) {
      inbox.cancel(id)
      res.json({ message: 'Cancelled.' })
      return
    }
    res.json(await inbox.approve(id))
  })
  return api
}
