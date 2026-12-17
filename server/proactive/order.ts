import { hasStartSource, type Task } from '../../shared/app.ts'
import type { WorkAttention } from '../../shared/memory.ts'
import { DAY } from '../connectors/time.ts'
import { dueTime } from './assess.ts'
import { routineMail } from './judgment.ts'

/** Imported suggestions can be much older than the task row. Use the
 * original evidence, never the completion order of the inbox scan. */
export function workRank(t: Task, zone: string, now: number, attention: WorkAttention = 'normal') {
  const review = t.status === 'input' || t.status === 'review'
  const f = t.finding
  const managed = !!f?.managed && t.status === 'suggested'
  const observed = managed ? f.observedAt : t.updatedAt
  const due = dueTime(t.due, zone) ?? Infinity
  const imminent = due >= now - DAY && due <= now + DAY
  const promoted = attention === 'prioritize'
  const routine =
    managed &&
    f.kind !== 'commitment' &&
    f.kind !== 'waiting' &&
    f.sources.length > 0 &&
    f.sources.every(routineMail)
  const eligible =
    review ||
    ((t.status === 'suggested' || t.status === 'later') &&
      attention !== 'quiet' &&
      !routine &&
      (!f || (hasStartSource(t) && (f.kind !== 'prepare' || due > now))))
  const waiting = managed && f.kind === 'waiting'
  // Stale mail can still be due soon. Never age user-saved work or a
  // pending review out of the ranking, or hide it from an explicit list.
  const backfill = managed && !imminent && observed < now - 2 * DAY
  const urgency = f?.kind === 'blocked' ? 2 : f?.kind === 'decision' ? 1 : 0
  return { eligible, promoted, review, waiting, backfill, priority: t.priority, imminent, urgency, due, observed }
}

type Rank = ReturnType<typeof workRank>
export function compareWork(a: Rank, b: Rank) {
  return (
    Number(b.eligible) - Number(a.eligible) ||
    Number(a.waiting) - Number(b.waiting) ||
    Number(b.promoted) - Number(a.promoted) ||
    Number(a.backfill) - Number(b.backfill) ||
    Number(b.priority) - Number(a.priority) ||
    Number(b.review) - Number(a.review) ||
    Number(b.imminent) - Number(a.imminent) ||
    (a.imminent && b.imminent ? a.due - b.due : 0) ||
    b.urgency - a.urgency ||
    a.due - b.due ||
    b.observed - a.observed
  )
}

export function rankedSuggestions(
  tasks: Task[],
  zone: string,
  now: number,
  attention: (t: Task) => WorkAttention,
) {
  return tasks
    .map((t) => ({ t, rank: workRank(t, zone, now, attention(t)) }))
    .filter(({ rank }) => rank.eligible)
    .sort((a, b) => compareWork(a.rank, b.rank))
    .map(({ t }) => t)
}
