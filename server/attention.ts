import type { Message, Routine } from '../shared/app.ts'
import type { Store } from './store.ts'
import { quietUntil } from './time.ts'

export function deferUntil(store: Store, routine: Routine, now: number) {
  if (!['brief', 'checkin'].includes(routine.kind)) return
  const quiet = quietUntil(store.settings, now)
  if (quiet && quiet > now) return quiet
  if (routine.kind === 'checkin') {
    const afterConversation = store.getMeta<number>('lastInteraction', 0) + 5 * 60 * 1000
    if (afterConversation > now) return afterConversation
  }
}

/** When a file has several versions, only the task for its current version
 * still needs a file review. Other tasks keep their original activity log. */
export function supersededReviews(store: Store) {
  const tasks = store.all('tasks')
  const current = new Map<string, string>()
  for (const t of tasks)
    if (t.artifact && ['review', 'done', 'archived'].includes(t.status)) current.set(t.artifact, t.id)
  for (const f of store.all('artifacts')) if (f.task) current.set(f.id, f.task)
  return new Set(
    tasks.filter((t) => t.artifact && t.status === 'review' && current.get(t.artifact) !== t.id).map((t) => t.id),
  )
}

type FollowUp = NonNullable<Message['followUps']>[number]
type Waiting = { item: FollowUp; key: string; at: number }
/** Remember the specific revision we resurfaced. A second deferral starts a new wait. */
export function pendingFollowUps(store: Store, now = Date.now(), brief = false, channel?: string) {
  const seen = store.getMeta<Record<string, number>>('resurfaced', {})
  const pending: Waiting[] = []
  const tasks = supersededReviews(store)
  const history = store.settings.history
  const archived = new Set(
    store
      .all('channels')
      .filter((c) => c.archived || c.kind === 'session' || (channel && !history && c.id !== channel))
      .map((c) => c.id),
  )
  for (const a of store.all('approvals')) {
    if (archived.has(a.channel) || !['later', 'pending'].includes(a.state)) continue
    if (a.task) tasks.add(a.task)
    const age = now - a.updatedAt
    const threshold = a.state === 'later' ? (brief ? 0 : 30 * 60000) : 24 * 3600000
    if (age < threshold || seen[a.id] === a.updatedAt) continue
    pending.push({ item: { approval: a.id, task: a.task }, key: a.id, at: a.updatedAt })
  }
  for (const t of store.all('tasks')) {
    if (archived.has(t.channel) || tasks.has(t.id) || !['input', 'later', 'review'].includes(t.status)) continue
    if (now - t.updatedAt < 24 * 3600000 || seen[t.id] === t.updatedAt) continue
    pending.push({ item: { task: t.id }, key: t.id, at: t.updatedAt })
  }
  return pending.sort((a, b) => a.at - b.at).slice(0, 4)
}
export function markFollowUps(store: Store, pending: Waiting[]) {
  const seen = store.getMeta<Record<string, number>>('resurfaced', {})
  for (const row of pending) seen[row.key] = row.at
  store.meta('resurfaced', Object.fromEntries(Object.entries(seen).slice(-400)))
}
