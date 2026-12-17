import { taskDeadline, type BriefItem, type Message, type Task } from '../../shared/app.ts'
import type { SourceItem } from '../../shared/connectors.ts'
import { isRemote, sameModel } from '../../shared/goals.ts'
import type { Connectors } from '../connectors/index.ts'
import { activeChannel } from '../memory/scope.ts'
import { availableFindings } from './evidence.ts'
import { mailWindow } from './coverage.ts'
import { localBrief } from '../brief.ts'
import { citation } from '../context.ts'
import { workBriefPolicy } from '../memory/work.ts'
import { agenda } from '../structured.ts'
import { zoned } from '../time.ts'
import type { Job, Store } from '../store.ts'
import { changedSince, hash, revision } from './assess.ts'
import { rankedSuggestions } from './order.ts'
import type { Changes } from './state.ts'

/** A daily mail read may cover just one page of a backlog. Show saved
 * suggestions separately from fresh excerpts, including when only part of
 * a group was read. These links never count as an observation or a reason
 * to prepare work, and ordinary check-ins stay quiet. */
export function withEarlierSuggestions(
  s: Store,
  kit: Pick<Connectors, 'list'>,
  j: Job,
  rows: SourceItem[],
  update?: Partial<Message>,
  now = Date.now(),
) {
  const { channel } = j.compose
  if (
    j.mode !== 'brief' ||
    isRemote(j.model) ||
    !sameModel(s.settings.model, j.model) ||
    !activeChannel(s, channel)
  )
    return update
  const ids = new Set(rows.map((r) => r.id))
  const pending = s.all('tasks').filter((t) => {
    const f = t.finding
    return (
      t.channel === channel &&
      t.status === 'suggested' &&
      !t.routine &&
      f &&
      !f.needsCheck &&
      f.sources[0]?.kind === 'mail' &&
      f.sources[0].id === t.sourceId &&
      f.observedAt >= now - mailWindow &&
      f.observedAt <= now &&
      f.sources.some((ref) => !ids.has(ref.id)) &&
      !rows.some((r) => changedSince(t, r))
    )
  })
  if (!pending.length) return update
  const allowed = availableFindings(s, kit, pending, now)
  const zone = s.settings.timezone
  const policy = workBriefPolicy(s, channel, j.model)
  const earlier = rankedSuggestions(
    pending.filter((t) => allowed.has(t.id)),
    zone,
    now,
    (t) => policy.attention(t.finding!.sources),
  )
    .slice(0, 3)
    .map(({ id, updatedAt }) => ({ id, updatedAt }))
  if (!earlier.length) return update
  const label =
    earlier.length === 1
      ? 'One earlier suggestion is still open.'
      : earlier.length + ' earlier suggestions are still open.'
  return {
    ...update,
    text: [update?.text, label].filter(Boolean).join('\n\n'),
    brief: { ...(update?.brief ?? { intro: label, calendar: '', items: [] }), earlier },
  }
}

function nextStep(task: Task) {
  if (task.finding?.needsCheck) return 'Check the new mail before starting.'
  if (task.finding?.kind === 'prepare') return 'I can prepare an agenda and pull in related material.'
  if (task.finding?.kind === 'commitment') return 'I can outline the next steps.'
  if (task.finding?.kind === 'waiting') return 'I can suggest a follow-up.'
  if (task.finding?.sources[0].kind === 'mail') return 'I can draft a reply for your review.'
  return 'I can pull together the next steps.'
}

/** An imminent event still gets one heads-up when the invitation has not
 * changed since the morning brief. A calendar entry need not be a task. */
function calendarItems(s: Store, j: Job, rows: SourceItem[], now: number, shown: Task[]) {
  const events = rows.filter((i) => i.kind === 'event')
  if (j.mode === 'brief') return events
  const seen = s.getMeta<string[]>('eventHeadsUp', [])
  const next = events
    .filter((i) => {
      const time = Date.parse(i.start || i.date)
      return (
        !i.allDay && time > now && time <= now + 90 * 60000 && !seen.includes(hash(j.compose.channel, revision(i)))
      )
    })
    .slice(0, 3)
  if (next.length)
    s.meta('eventHeadsUp', [...seen, ...next.map((i) => hash(j.compose.channel, revision(i)))].slice(-150))
  return next.filter((i) => !shown.some((t) => t.sourceId === i.id))
}

export function renderUpdate(
  s: Store,
  j: Job,
  rows: SourceItem[],
  changes: Changes,
  now: number,
): Partial<Message> | undefined {
  const { timezone: zone, name } = s.settings
  const daily = j.mode === 'brief'
  const itemsById = new Map(rows.map((i) => [i.id, i]))
  const policy = workBriefPolicy(s, j.compose.channel, j.model)
  const evidence = (task: Task) => task.finding?.sources.map((i) => itemsById.get(i.id) || i) || []
  // Reconciliation can hold a newly created suggestion again when another
  // page contains newer mail in the same group. Use its final state here.
  const current = (tasks: Task[]) =>
    tasks.flatMap(({ id }) => {
      const t = s.get('tasks', id)
      return t?.channel === j.compose.channel && t.status === 'suggested' && t.finding ? [t] : []
    })
  const pending = daily
    ? s
        .all('tasks')
        .filter(
          (t) =>
            t.channel === j.compose.channel &&
            t.status === 'suggested' &&
            t.finding?.sources.every((i) => itemsById.has(i.id)),
        )
    : current(changes.urgent)
  const ranked = rankedSuggestions(pending, zone, now, (t) => policy.attention(evidence(t)))
  const visible = ranked.slice(0, 3)
  const events = calendarItems(
    s,
    j,
    rows.filter((i) => i.kind === 'event' && policy.attention(i) !== 'quiet'),
    now,
    visible,
  )
  const calendar = agenda(events, zone, now)
  const sources = new Map(events.map((i) => [i.id, citation(i)]))
  const entries: BriefItem[] = visible.map((t) => {
    for (const ref of t.finding!.sources) {
      const item = itemsById.get(ref.id)
      if (item) sources.set(item.id, citation(item))
    }
    const source = [...sources.keys()].indexOf(t.sourceId!) + 1
    const due = t.due ? 'Due ' + taskDeadline(t.due, zone) + '. ' : ''
    return {
      title: t.title,
      task: t.id,
      taskUpdatedAt: t.updatedAt,
      status: t.status,
      detail: due + t.summary + ' ' + nextStep(t),
      source: source || undefined,
    }
  })
  const reviews: BriefItem[] = []
  for (const [id, change] of changes.reviews) {
    const task = s.need('tasks', id)
    const latest = change.sources[0]
    sources.set(latest.id, latest)
    reviews.push({
      title: task.title,
      task: id,
      status: task.status,
      detail: task.summary,
      source: [...sources.keys()].indexOf(latest.id) + 1,
    })
  }
  const open = daily
    ? (localBrief(s, j, []).brief?.items || []).filter((i) => !changes.reviews.has(i.task || ''))
    : []
  const ordered = [...reviews, ...entries, ...open]
  const main = ordered.slice(0, 3)
  const shown = new Set(main.map((i) => i.task))
  const other = daily
    ? []
    : rankedSuggestions(
        current(changes.added).filter((t) => !t.priority),
        zone,
        now,
        (t) => policy.attention(evidence(t)),
      )
  const extra = new Set([
    ...ordered.slice(3).flatMap((i) => (i.task ? [i.task] : [])),
    ...ranked.slice(3).map((t) => t.id),
    ...other.map((t) => t.id),
  ])
  const more = [...extra].filter((id) => !shown.has(id)).slice(0, 3)
  if (!calendar && !main.length) return
  const hour = zoned(now, zone).hour
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  const intro = daily
    ? greeting +
      (name && name !== 'You' ? ', ' + name.split(' ')[0] : '') +
      '.' +
      (main.length ? ' Here’s where I’d start.' : '')
    : main.length
      ? main.length === 1
        ? 'One thing needs your attention.'
        : 'A few things need your attention.'
      : 'Coming up on your calendar.'
  const text = [
    intro,
    calendar,
    main.map((i) => '- ' + i.title + ' · ' + i.detail + (i.source ? ' [' + i.source + ']' : '')).join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n')
  return {
    text,
    brief: { intro, calendar, items: main, ...(more.length && { more }) },
    sources: [...sources.values()],
  }
}

export function historySummary(changes: Changes) {
  const notes = [
    changes.reviews.size && changes.reviews.size + ' awaiting another look',
    changes.added.length && changes.added.length + ' new suggestion' + (changes.added.length === 1 ? '' : 's'),
    changes.updated && changes.updated + ' updated',
    changes.retired && changes.retired + ' retired',
  ].filter(Boolean)
  return notes.length ? 'Tasks · ' + notes.join(' · ') : 'No new priority items.'
}
