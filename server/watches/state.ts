import { z } from 'zod'
import { isRemote } from '../../shared/goals.ts'
import type { WatchView } from '../../shared/watches.ts'
import { hash } from '../proactive/assess.ts'
import { AppError, type Store } from '../store.ts'
import { quietUntil } from '../time.ts'

const key = z.string().min(1).max(1024)
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/)
const instant = z.int().nonnegative()
const base = z.strictObject({
  schema: z.literal(1),
  id: z.uuid(),
  revision: z.int().positive(),
  channel: key,
  origin: key,
  requestHash: fingerprint,
  createdAt: instant,
  status: z.enum(['watching', 'paused', 'completed', 'cancelled']),
  condition: z.enum(['reply', 'silence', 'change']),
  output: z.enum(['notify', 'draft', 'summary']),
  deadline: instant.optional(),
  connector: key,
  grant: fingerprint,
  sourceId: z.string().min(1).max(16_384),
  baseline: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('gmail'),
      thread: fingerprint,
      requireSent: z.boolean(),
      sender: fingerprint.optional(),
      messages: z.array(fingerprint).max(200),
    }),
    z.strictObject({
      kind: z.literal('github'),
      number: z.int().positive(),
      date: instant,
      title: fingerprint,
      summary: fingerprint,
      description: fingerprint,
      labels: fingerprint,
      state: z.enum(['open', 'closed']),
      draft: z.boolean(),
    }),
  ]),
  nextCheck: instant,
  checkedAt: instant.optional(),
  closedAt: instant.optional(),
  failures: z.int().nonnegative(),
  diagnostic: z.enum([
    'baseline',
    'unchanged',
    'observed',
    'unavailable',
    'incomplete',
    'access',
    'answered',
    'reply',
    'change',
    'deadline',
    'late',
    'paused',
    'cancelled',
  ]),
  observed: fingerprint.optional(),
  // Earliest matching receipt seen, even if a later snapshot drops it.
  pendingReplyAt: instant.optional(),
  result: key.optional(),
  replyHash: fingerprint.optional(),
})
const schema = base.refine(
  (w) =>
    (w.condition === 'change') === (w.baseline.kind === 'github') &&
    (w.condition !== 'silence' || (!!w.deadline && w.output === 'notify')) &&
    (w.condition !== 'change' || (!w.deadline && w.output !== 'draft')) &&
    (!w.deadline || w.deadline > w.createdAt),
)
export type Watch = z.infer<typeof schema>
export type Baseline = Watch['baseline']

/** Deleting the original chat message (including channel deletion and workspace
 * reset) also deletes the watch. A rolled-back install is safe to retry. */
const installed = new WeakSet<Store>()
function install(s: Store) {
  if (installed.has(s)) return
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS conditional_watches (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'messages' CHECK(kind = 'messages'),
      origin TEXT NOT NULL UNIQUE,
      value TEXT NOT NULL CHECK(json_valid(value)),
      FOREIGN KEY(kind,origin) REFERENCES items(kind,id) ON DELETE CASCADE
    )
  `)
  if (!s.db.isTransaction) installed.add(s)
}

export function watches(s: Store): Watch[] {
  install(s)
  const rows = s.db
    .prepare(
      "SELECT id,origin,value FROM conditional_watches ORDER BY coalesce(json_extract(value,'$.closedAt'),0) DESC, rowid DESC",
    )
    .all()
  return rows.flatMap((row) => {
    // An older app must never execute or rewrite a newer watch format.
    const parsed = schema.safeParse(JSON.parse(String(row.value)))
    return parsed.success && parsed.data.id === row.id && parsed.data.origin === row.origin ? [parsed.data] : []
  })
}

export function watchChannel(s: Store, id: string) {
  const channel = s.get('channels', id)
  if (!channel || channel.archived || (channel.kind !== 'main' && channel.kind !== 'channel')) return false
  if (!channel.parent) return true
  const parent = s.get('channels', channel.parent)
  return parent?.kind === 'group' && !parent.archived && !parent.parent
}

export function visible(s: Store, w: Watch) {
  const origin = s.get('messages', w.origin)
  return !!(
    watchChannel(s, w.channel) &&
    origin &&
    origin.channel === w.channel &&
    origin.role === 'user' &&
    origin.status === 'done' &&
    !origin.internal &&
    !origin.task &&
    hash(origin.text) === w.requestHash
  )
}

export const active = (w: Watch) => w.status === 'watching' || w.status === 'paused'
export const watchTitle = (w: Watch) => {
  if (w.baseline.kind === 'github') return 'Pull request #' + w.baseline.number
  return w.condition === 'silence' ? 'No reply in Gmail' : 'Next reply in Gmail'
}

/** The worker commits the watch and its chat receipt in the same transaction.
 * A retry of the same request, or a duplicate instruction on the same thread,
 * must never reset the baseline or revive a paused watch. */
export function insertWatch(s: Store, watch: Watch) {
  const rows = watches(s)
  const same = rows.find(
    (row) =>
      row.origin === watch.origin ||
      (active(row) &&
        row.channel === watch.channel &&
        row.grant === watch.grant &&
        row.condition === watch.condition &&
        row.output === watch.output &&
        row.deadline === watch.deadline &&
        (row.baseline.kind === 'gmail' && watch.baseline.kind === 'gmail'
          ? row.baseline.thread === watch.baseline.thread && row.baseline.sender === watch.baseline.sender
          : row.sourceId === watch.sourceId)),
  )
  if (same) return same
  if (rows.filter(active).length >= 32)
    throw new AppError('Cancel an unused watch in Tasks before starting another. You can keep up to 32.', 409)
  const value = schema.parse(watch)
  s.db
    .prepare('INSERT INTO conditional_watches(id,origin,value) VALUES(?,?,?)')
    .run(value.id, value.origin, JSON.stringify(value))
  s.touch()
  return value
}

type Update = Partial<
  Pick<
    Watch,
    | 'status'
    | 'nextCheck'
    | 'checkedAt'
    | 'closedAt'
    | 'failures'
    | 'diagnostic'
    | 'observed'
    | 'pendingReplyAt'
    | 'result'
    | 'replyHash'
  >
>

/** Also used after asynchronous reads. No stale completion can overwrite a
 * pause, cancellation, newer observation or an already delivered result. */
export function updateWatch(s: Store, watch: Watch, patch: Update) {
  const next = schema.parse({ ...watch, ...patch, revision: watch.revision + 1 })
  if (!active(next) && next.baseline.kind === 'gmail') next.baseline.messages = []
  const result = s.db
    .prepare("UPDATE conditional_watches SET value=? WHERE id=? AND json_extract(value,'$.revision')=?")
    .run(JSON.stringify(next), watch.id, watch.revision)
  if (!result.changes) throw new AppError('This watch changed. Check its status and try again.', 409)
  if (!active(next)) {
    const remove = s.db.prepare('DELETE FROM conditional_watches WHERE id=?')
    for (const row of watches(s)
      .filter((w) => !active(w))
      .slice(32))
      remove.run(row.id)
  }
  s.touch()
  return next
}

export function deferred(
  s: Store,
  now: number,
): { reason: NonNullable<WatchView['deferred']>; until?: number } | undefined {
  const settings = s.settings
  if (!settings.background) return { reason: 'background' }
  if (isRemote(settings.model)) return { reason: 'local' }
  const quiet = quietUntil(settings, now)
  if (quiet && quiet > now) return { reason: 'quiet', until: quiet }
  const idle = s.getMeta<number>('lastInteraction', 0) + 5 * 60_000
  if (idle > now || s.liveJobs().length) return { reason: 'busy', until: idle > now ? idle : undefined }
}
