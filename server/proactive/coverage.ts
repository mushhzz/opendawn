import type { Task } from '../../shared/app.ts'
import type { Connector, MailBoundary, SearchOptions, SearchResult, SourceItem } from '../../shared/connectors.ts'
import { isRemote } from '../../shared/goals.ts'
import type { Connectors } from '../connectors/index.ts'
import { check, describe } from '../connectors/common.ts'
import { DAY, validMailBoundary, validMailCursor } from '../connectors/time.ts'
import { forBrief } from '../inbox.ts'
import { workBriefPolicy, workAttention } from '../memory/work.ts'
import type { Job, Store } from '../store.ts'
import { eligible, hash, revision } from './assess.ts'

// The assessor takes 24 records across all sources. Keep room for other kinds,
// and reserve a fresh poll even when every selected account has a backlog.
const batch = 16
export const mailWindow = 14 * DAY
const poll = 4
const storage = 'mailCoverage'
const digest = /^[a-f0-9]{64}$/

interface Position {
  grant: string
  sent: boolean
  swept: number
  stop?: MailBoundary
  /** Freeze the query while the provider's continuation is in use. */
  page?: { until: number; cursor: string; head?: MailBoundary; recent: string[] }
}
interface Ledger {
  positions: Record<string, Position>
  turns: Record<string, number>
  observed?: true
}
export interface MailCoverage extends SearchResult {
  /** Call in the publication transaction, including for successful empty pages.
   * False means some mail is still outstanding. Never commit a failed assessment. */
  commit(assessed: readonly SourceItem[]): boolean
}

const ledger = (s: Store) => s.getMeta<Ledger>(storage, { positions: {}, turns: {} })
const grant = (c: Connector) => hash(c.id, c.createdAt, c.kind, c.google?.services, c.work)
const available = (c: Connector) =>
  c.sources.includes('mail') &&
  (!c.work || c.work.briefs) &&
  (c.kind === 'folder' ||
    (c.kind === 'google' && c.google?.services.includes('gmail')) ||
    (c.kind === 'microsoft' && c.work?.briefs))

function valid(position: Position, now: number, windowMs: number) {
  const { stop, page, swept } = position
  if (!Number.isSafeInteger(swept) || swept > now || (stop && !validMailBoundary(stop))) return false
  // Periodic full passes pick up late imports, label changes and shifts in
  // provider pages. Finish any current pass before scheduling another one.
  if (!page) return now - swept < Math.min(DAY, windowMs)
  return (
    Number.isSafeInteger(page.until) &&
    page.until > now - windowMs &&
    page.until <= now + 1 &&
    validMailCursor(page.cursor) &&
    Array.isArray(page.recent) &&
    page.recent.every((id) => digest.test(id)) &&
    (!page.head || validMailBoundary(page.head))
  )
}

/** A refusal or timeout on one account must leave the other accounts usable. */
async function readPage(
  kit: Connectors,
  options: Pick<SearchOptions, 'timeZone' | 'from' | 'until' | 'includeSent'> & {
    connectorId: string
    signal: AbortSignal
    limit: number
    mailPage: NonNullable<SearchOptions['mailPage']>
  },
): Promise<SearchResult> {
  try {
    return await kit.recent({ ...options, kind: 'mail', background: true })
  } catch (error) {
    options.signal.throwIfAborted()
    return { items: [], errors: [{ connectorId: options.connectorId, message: describe(error) }], truncated: true }
  }
}

function rotate<T>(rows: T[], start: number, count: number) {
  const offset = start % (rows.length || 1)
  return [...rows.slice(offset), ...rows.slice(0, offset)].slice(0, count)
}

/** A watch can encounter a suggestion on a page that the next scheduled
 * check has already passed. Only refresh its original, signed inbound row. */
function preparationRefs(tasks: Task[], accounts: Connector[], from: number, now: number) {
  return tasks
    .flatMap((task) => {
      const f = task.finding
      const ref = f?.sources[0]
      const evidence = f?.evidence?.[0]
      if (
        !f?.managed ||
        !f.prepareOnCheck ||
        f.kind === 'waiting' ||
        f.kind === 'commitment' ||
        !ref ||
        ref.id !== task.sourceId ||
        ref.kind !== 'mail' ||
        !evidence ||
        evidence.outgoing ||
        !(Date.parse(ref.date) >= from && Date.parse(ref.date) <= now) ||
        !accounts.some((a) => a.id === ref.connectorId && a.kind !== 'microsoft')
      )
        return []
      return [{ task, ref, stamp: evidence.revision }]
    })
    .sort((a, b) => Number(b.task.priority) - Number(a.task.priority) || a.task.createdAt - b.task.createdAt)
}

/** Read mail summaries only. A cursor belongs to a channel, an exact grant and
 * a single Inbox/Sent scope. Watches share Inbox observations with check-ins. */
export async function mailCoverage(
  s: Store,
  kit: Connectors,
  j: Job,
  signal: AbortSignal,
  includeSent = false,
  now = Date.now(),
  windowMs = mailWindow,
): Promise<MailCoverage> {
  signal.throwIfAborted()
  check(Number.isSafeInteger(windowMs) && windowMs > 0 && windowMs <= mailWindow, 'Invalid recent mail window.')
  const daily = j.mode === 'brief' || j.mode === 'checkin'
  check(!isRemote(j.model) && (daily || (j.mode === 'answer' && j.routine)), 'Choose a local mail check.')
  const settings = s.settings
  const workspace = s.workspaceId
  const channel = j.compose.channel
  const previous = ledger(s)
  const observed = s.getMeta<Record<string, string>>('observations', {})
  // A cleared observation history also clears the trust in earlier sweeps.
  // Empty or promotion-only pages can legitimately advance without history.
  if (previous.observed && !Object.keys(observed).length) {
    previous.positions = {}
    delete previous.observed
    s.meta(storage, previous)
  }
  const accounts = kit.list().filter(available)
  // Alternating a watch with a sent-enabled check must eventually visit
  // every account in both scopes, even when their schedules line up.
  const includeOutgoing = Boolean(daily && includeSent && settings.sentMailBriefs)
  const turn = hash(channel, includeOutgoing)
  const start = previous.turns[turn] || 0
  const selected = rotate(accounts, start, poll)
  const share = (budget: number, index: number) =>
    Math.floor(budget / selected.length) + Number(index < budget % selected.length)
  const suggested = s.all('tasks').filter((t) => t.channel === channel && t.status === 'suggested')
  const pending =
    settings.prepare && daily && j.scheduled && j.routine
      ? workBriefPolicy(s, channel, j.model).rank(
          preparationRefs(suggested, accounts, now - windowMs, now),
          ({ task }) => task.finding!.sources,
        )
      : []
  const reserve = Math.min(2, pending.length)
  const active = new Set(
    suggested
      .filter((t) => j.mode === 'brief' || t.due)
      .flatMap((t) => t.finding?.sources.filter((i) => i.kind === 'mail').map((i) => i.connectorId) || []),
  )
  const reads = await Promise.all(
    selected.map(async (account, index) => {
      const id = account.id
      const access = grant(account)
      const sent = account.kind === 'google' && includeOutgoing
      const key = hash(channel, access, sent, windowMs)
      const saved = previous.positions[key]
      const prior = saved && valid(saved, now, windowMs) ? saved : undefined
      const page = prior?.page
      const read = (limit: number, stop?: MailBoundary, cursor?: string, until = now + 1) =>
        readPage(kit, {
          connectorId: id,
          includeSent: sent,
          timeZone: settings.timezone,
          from: new Date(until - 1 - windowMs).toISOString(),
          until: new Date(until).toISOString(),
          limit,
          signal,
          mailPage: {
            cursor,
            stop,
            keep: cursor ? 0 : active.has(id) ? limit : 1,
            allowed: sent ? () => !!s.settings.sentMailBriefs : undefined,
          },
        })
      const [older, fresh] = await Promise.all([
        read(share(batch - reserve, index), prior?.stop, page?.cursor, page?.until),
        page ? read(share(poll, index), page.head) : undefined,
      ])
      return { id, key, access, sent, prior, older, fresh }
    }),
  )
  signal.throwIfAborted()

  const live = () => new Set(kit.list().filter(available).map(grant))
  const present = new Set(
    reads.flatMap(({ older, fresh }) => [...older.items, ...(fresh?.items || [])].map((i) => i.id)),
  )
  const missing = pending.filter(({ ref }) => !present.has(ref.id))
  const prepTurn = hash(channel, 'preparation')
  const refresh = rotate(missing, previous.turns[prepTurn] || 0, reserve)
  const extra = await Promise.all(
    refresh.map(async ({ task, ref, stamp }) => {
      const account = accounts.find((c) => c.id === ref.connectorId)!
      const current = () =>
        s.settings.prepare &&
        s.get('tasks', task.id)?.updatedAt === task.updatedAt &&
        live().has(grant(account)) &&
        workAttention(s, channel, task.finding!.sources, j.model) !== 'quiet'
      if (!current()) return
      const refreshed = await readPage(kit, {
        connectorId: account.id,
        timeZone: settings.timezone,
        from: new Date(now - windowMs).toISOString(),
        until: new Date(now + 1).toISOString(),
        limit: 1,
        signal,
        mailPage: { keep: 1, recheck: ref.id, allowed: current },
      })
      const item = refreshed.items.find(
        (i) =>
          i.id === ref.id &&
          i.connectorId === account.id &&
          i.kind === 'mail' &&
          i.inInbox !== false &&
          !i.sentByMe &&
          revision(i) === stamp,
      )
      return { item, current, errors: refreshed.errors }
    }),
  )
  signal.throwIfAborted()
  const current = live()
  const allowSent = s.settings.sentMailBriefs
  const result: SearchResult = { items: [], errors: [], truncated: accounts.length > selected.length }
  const changes = reads.map(({ id, key, access, sent, prior, older, fresh }) => {
    const allowed = current.has(access) && (!sent || allowSent)
    const errors = [...older.errors, ...(fresh?.errors || [])]
    const next = older.mailPage?.next
    const recent = prior?.page?.recent || []
    if (next && (!validMailCursor(next) || recent.includes(hash(next))))
      errors.push({ connectorId: id, message: 'The mailbox returned an invalid or repeated page.' })
    const failed = !allowed || errors.length > 0 || (older.truncated && !next && !older.mailPage?.limited)
    result.errors.push(...errors)
    result.truncated ||= failed || older.truncated || !!fresh?.truncated
    const rows = allowed
      ? [...(fresh?.items || []), ...older.items].filter(
          (i) =>
            i.kind === 'mail' &&
            i.connectorId === id &&
            (i.inInbox || (i.sentByMe ? sent : i.inInbox !== false)) &&
            (!prior?.page || Date.parse(i.date) >= now - windowMs),
        )
      : []
    const items = forBrief(s, [...new Map(rows.map((row) => [row.id, row])).values()], now)
    result.items.push(...items)
    const needed = items
      .filter((i) => eligible(i, now) && observed[hash(channel, id, i.id)] !== revision(i))
      .map(revision)
    // A truncated poll can contain a second burst. Keep its previous marker so
    // the next pass visits the gap after reaching the end of the older pages.
    let head = prior?.page ? prior.page.head : older.mailPage?.head
    const polled = fresh?.mailPage?.head
    if (polled && !fresh?.truncated && polled.first !== head?.first) head = polled
    const position: Position = {
      grant: access,
      sent,
      swept: !next && !prior?.stop ? now : (prior?.swept ?? now),
      stop: next ? prior?.stop : head,
      page: next
        ? { cursor: next, until: prior?.page?.until ?? now + 1, head, recent: [...recent, hash(next)].slice(-8) }
        : undefined,
    }
    return { key, position, failed, needed }
  })
  for (const value of extra) {
    if (!value || !value.current()) continue
    result.errors.push(...value.errors)
    result.truncated ||= !!value.errors.length
    if (value.item) result.items.push(...forBrief(s, [value.item], now))
  }

  // A rejected/expired provider token must not poison every future read,
  // even if this failed pass never reaches worker publication.
  const invalid = changes.filter((c) => c.failed && previous.positions[c.key])
  if (invalid.length && s.workspaceId === workspace) {
    const state = ledger(s)
    for (const { key } of invalid)
      if (JSON.stringify(state.positions[key]) === JSON.stringify(previous.positions[key]))
        delete state.positions[key]
    s.meta(storage, state)
  }

  return {
    ...result,
    commit(assessed) {
      signal.throwIfAborted()
      if (s.workspaceId !== workspace) return false
      const state = ledger(s)
      const grants = live()
      const sent = s.settings.sentMailBriefs
      const done = new Set(assessed.filter((i) => i.kind === 'mail').map(revision))
      let complete = !result.truncated
      for (const { key, position, failed, needed } of changes) {
        if (
          failed ||
          !grants.has(position.grant) ||
          (position.sent && !sent) ||
          !needed.every((stamp) => done.has(stamp)) ||
          JSON.stringify(state.positions[key]) !== JSON.stringify(previous.positions[key])
        ) {
          complete = false
          continue
        }
        delete state.positions[key]
        if (position.page || position.stop) state.positions[key] = position
      }
      state.positions = Object.fromEntries(
        Object.entries(state.positions)
          .filter(([, p]) => grants.has(p.grant) && (!p.sent || sent))
          .slice(-128),
      )
      if (!Object.keys(state.positions).length) delete state.observed
      else if (!state.observed && Object.keys(s.getMeta('observations', {})).length) state.observed = true
      if (accounts.length > selected.length) state.turns[turn] = (start + selected.length) % accounts.length
      if (missing.length > refresh.length)
        state.turns[prepTurn] = ((previous.turns[prepTurn] || 0) + refresh.length) % missing.length
      state.turns = Object.fromEntries(Object.entries(state.turns).slice(-64))
      if (JSON.stringify(state) !== JSON.stringify(ledger(s))) s.meta(storage, state)
      return complete
    },
  }
}
