import { randomUUID } from 'node:crypto'
import type { Router } from 'express'
import { z } from 'zod'
import { canFollowMessage as plain, type Message, type FollowCheck } from '../shared/app.ts'
import { AppError, type Store, type Job } from './store.ts'
import { promises } from './commitments.ts'
import type { Connectors } from './connectors/index.ts'

const day = 86_400_000
type Mailbox = Pick<Connectors, 'list' | 'threadActivity'>
type Target = { origin: string; before?: string; check: FollowCheck }
const schedule = z
  .object({
    action: z.enum(['message', 'gmail', 'tomorrow', 'close']),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict()

function sendReceipt(s: Store, m: Message) {
  const a = m.approval ? s.get('approvals', m.approval) : undefined
  if (
    !a ||
    a.state !== 'approved' ||
    a.channel !== m.channel ||
    a.task !== m.task ||
    a.action.type !== 'send_email' ||
    !a.result?.id
  )
    return
  return { connection: a.action.connectorId, sent: a.result.id }
}

function connected(kit: Mailbox, id: string) {
  return kit.list().some((c) => c.id === id && c.kind === 'google' && c.google?.services.includes('gmail'))
}

function ordinary(s: Store, m: Message) {
  const ch = s.get('channels', m.channel)
  return !!ch && !ch.archived && ch.kind !== 'session' && !m.internal && m.status === 'done'
}

export function changeFollowCheck(s: Store, kit: Mailbox, id: string, body: unknown, now = Date.now()) {
  const { action, updatedAt } = schedule.parse(body)
  const m = s.need('messages', id)
  if (updatedAt !== m.updatedAt) throw new AppError('This follow-up changed. Review it again.', 409)
  const current = m.followCheck
  if (action === 'close') {
    if (!current) throw new AppError('There is no current follow-up.', 409)
    return s.patch('messages', id, { followCheck: { ...current, status: 'closed' } })
  }
  if (!ordinary(s, m)) throw new AppError('Choose a message in an active conversation.', 409)
  const postpone = action === 'tomorrow'
  if (postpone && (!current || !['shown', 'unavailable'].includes(current.status)))
    throw new AppError('Only a current follow-up can be postponed.', 409)
  if (!postpone && current && !['closed', 'activity'].includes(current.status))
    throw new AppError('A follow-up already exists.', 409)
  const email = action === 'gmail' || (postpone && current?.kind === 'gmail')
  if (email) {
    const receipt = sendReceipt(s, m)
    if (!receipt || !connected(kit, receipt.connection))
      throw new AppError('The original Gmail receipt or connection is unavailable.', 409)
  } else if (!plain(m)) throw new AppError('Choose a plain chat message.')
  const followCheck: FollowCheck = {
    id: randomUUID(),
    kind: email ? 'gmail' : 'message',
    status: 'waiting',
    at: now + day * (postpone ? 1 : 2),
  }
  return s.patch('messages', id, { followCheck })
}

export function registerQuiet(api: Router, s: Store, kit: Mailbox) {
  api.post('/messages/:id/follow-up', (req, res) => res.json(changeFollowCheck(s, kit, req.params.id, req.body)))
}

function scope(s: Store, j: Job) {
  const { history, quietFollowUp } = s.settings
  const channel = s.get('channels', j.compose.channel)
  if (
    !channel ||
    channel.archived ||
    channel.kind === 'session' ||
    j.threadOnly ||
    !['brief', 'checkin'].includes(j.mode)
  )
    return
  const allowed = new Set(
    s
      .all('channels')
      .filter((c) => !c.archived && c.kind !== 'session' && (history || c.id === channel.id))
      .map((c) => c.id),
  )
  return { allowed, quietFollowUp }
}

function eligible(s: Store, m: Message, now: number, automatic: boolean) {
  if (!m.followCheck && !automatic) return
  if (!m.followCheck && (m.role !== 'user' || m.createdAt > now - 2 * day || m.createdAt < now - 7 * day)) return
  if (!ordinary(s, m)) return
  if (m.followCheck) {
    const { kind, at, status } = m.followCheck
    if (status !== 'waiting' || at > now) return
    if (kind === 'gmail' ? !sendReceipt(s, m) : !plain(m)) return
    return m.followCheck
  }
  if (
    !automatic ||
    m.createdAt > now - 2 * day ||
    m.createdAt < now - 7 * day ||
    !plain(m) ||
    m.role !== 'user' ||
    m.quote ||
    m.attachments?.length ||
    m.voice ||
    m.sources?.length ||
    m.webSources?.length
  )
    return
  // These are questions to the user, never assertions that the task is overdue.
  if (!promises(m.text).length) return
  return { id: randomUUID(), kind: 'promise', status: 'waiting', at: m.createdAt + 2 * day } as FollowCheck
}

function replies(rows: Message[]) {
  return new Set(
    rows
      .filter((m) => m.role === 'user' && m.status === 'done' && !m.internal && m.quote)
      .map((m) => m.channel + '\n' + m.quote),
  )
}

/** No query, contact, excerpt or message body is passed to a model by this check.
 * A new Gmail message in either direction closes the nudge. Errors never count
 * as evidence of a quiet thread. */
export async function checkQuiet(s: Store, kit: Mailbox, j: Job, signal: AbortSignal, now = Date.now()) {
  const access = scope(s, j)
  if (!access) return []
  const rows = s.all('messages').filter((m) => access.allowed.has(m.channel))
  const answered = replies(rows)
  const targets: Target[] = []
  for (const m of rows) {
    const check = eligible(s, m, now, !!access.quietFollowUp)
    if (!check || (check.kind === 'promise' && answered.has(m.channel + '\n' + m.id))) continue
    targets.push({ origin: m.id, before: m.followCheck?.id, check: { ...check, status: 'shown' } })
  }
  const due = targets.sort((a, b) => Number(!a.before) - Number(!b.before) || a.check.at - b.check.at).slice(0, 3)
  // Share one bounded read window across this check-in.
  const stop = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
  await Promise.all(
    due.map(async (entry) => {
      if (entry.check.kind !== 'gmail') return
      const receipt = sendReceipt(s, s.need('messages', entry.origin))
      try {
        signal.throwIfAborted()
        if (!receipt || !connected(kit, receipt.connection)) throw new Error('Disconnected')
        const changed = await kit.threadActivity(receipt.connection, receipt.sent, stop)
        stop.throwIfAborted()
        entry.check.status = changed ? 'activity' : 'shown'
      } catch {
        signal.throwIfAborted()
        entry.check.status = 'unavailable'
      }
    }),
  )
  signal.throwIfAborted()
  return due
}

/** Called inside the same transaction as delivery. Re-check the scope and
 * original message after asynchronous app reads and optional brief ranking. */
export function settleChecks(s: Store, kit: Mailbox, j: Job, checks: Target[], now = Date.now()) {
  const refs: NonNullable<Message['quietLinks']> = []
  if (!checks.length) return refs
  const access = scope(s, j)
  if (!access) return refs
  const answered = checks.some((t) => !t.before) ? replies(s.all('messages')) : undefined
  for (const { origin, before, check } of checks) {
    const m = s.get('messages', origin)
    if (!m || m.followCheck?.id !== before || !access.allowed.has(m.channel)) continue
    const pending = eligible(s, m, now, !!access.quietFollowUp)
    if (!pending || pending.kind !== check.kind || pending.at !== check.at) continue
    if (check.kind === 'promise' && answered?.has(m.channel + '\n' + m.id)) continue
    const receipt = sendReceipt(s, m)
    const next: FollowCheck =
      check.kind === 'gmail' && (!receipt || !connected(kit, receipt.connection))
        ? { ...check, status: 'unavailable' }
        : check
    s.patch('messages', m.id, { followCheck: next })
    if (next.status !== 'activity') refs.push({ message: m.id, check: next.id })
  }
  return refs
}
