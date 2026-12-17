import type { Finding, Task } from '../../shared/app.ts'
import type { SourceItem } from '../../shared/connectors.ts'
import { citation } from '../context.ts'
import { entity, short, type Job, type Store } from '../store.ts'
import { dueTime, eligible, hash, revision, thread, type Assessment } from './assess.ts'

const hour = 3_600_000
const key = (j: Job, i: SourceItem) => hash(j.compose.channel, i.connectorId, i.id)
const seen = (s: Store) => s.getMeta<Record<string, string>>('observations', {})

/** Keep an unchanged row as context for new replies. No model call is needed
 * when all rows have already been considered. Never cache source text here. */
export function candidates(s: Store, j: Job, items: SourceItem[], now: number) {
  const previous = seen(s)
  const valid = items.filter((i) => eligible(i, now))
  const changed = (i: SourceItem) => previous[key(j, i)] !== revision(i)
  if (!valid.some(changed)) return []
  return valid.toSorted((a, b) => Number(changed(b)) - Number(changed(a))).slice(0, 24)
}

function prompt(item: SourceItem, kind: Assessment['kind'], outlook: boolean) {
  if (item.kind === 'event')
    return 'Prepare a concise agenda for this meeting using its details, related email and files.'
  if (item.kind === 'reminder') return 'Help me plan how to complete this reminder.'
  if (item.kind !== 'mail') return 'Summarize the key decisions and next steps in this source.'
  if (kind === 'waiting') return 'Summarize what I am waiting for and suggest a follow-up in chat for my review.'
  if (item.sentByMe)
    return 'Summarize my commitment and outline how to deliver it. Leave the plan in chat for review.'
  if (outlook) return 'Suggest a response to this Outlook message. Leave it in chat for me to copy.'
  return 'Draft a reply to this email for my review.'
}

function approaching(due: string | undefined, kind: Finding['kind'], zone: string, now: number) {
  const at = dueTime(due, zone)
  if (!at || kind === 'waiting') return false
  return kind === 'prepare' ? at > now && at <= now + 4 * hour : at > now - 24 * hour && at <= now + 12 * hour
}

function context(a: Assessment) {
  const people = new Set(
    a.items
      .filter((i) => i.kind === 'mail' && !i.sentByMe)
      .map((i) => i.from?.split('<')[0].trim().replace(/^"|"$/g, '') || i.from)
      .filter(Boolean),
  )
  const [first, ...others] = [...people]
  const who = a.items[0].sentByMe ? 'You' : a.items[0].kind === 'mail' ? first : undefined
  return (
    (who ? short(who, 50) + ' wrote ' : '') +
    '“' +
    a.quote +
    '”' +
    (who && !a.items[0].sentByMe && others.length
      ? ' Related mail from ' + short(others.join(' and '), 55) + '.'
      : '')
  )
}

export interface Changes {
  added: Task[]
  urgent: Task[]
  updated: number
  retired: number
}

/** Called synchronously inside the worker's publication transaction after
 * rechecking every grant. Missing rows are never proof of completion. */
export function reconcile(
  s: Store,
  j: Job,
  current: SourceItem[],
  rows: SourceItem[],
  actions: Assessment[],
  now: number,
  outlook: Set<string>,
) {
  const changes: Changes = { added: [], urgent: [], updated: 0, retired: 0 }
  const previous = seen(s)
  const zone = s.settings.timezone
  const active = new Map(current.map((i) => [i.id, i]))
  const tasks = s.all('tasks').filter((t) => t.channel === j.compose.channel && t.sourceId)
  const touched = new Set<string>()
  for (const action of actions) {
    const { items, kind, due } = action
    const primary = items[0]
    if (!items.every((i) => active.get(i.id) === i && rows.includes(i))) continue
    if (!items.some((i) => previous[key(j, i)] !== revision(i))) continue
    const keys = [...new Set(items.map(thread))]
    const matches = tasks.filter(
      (t) => items.some((i) => i.id === t.sourceId) || t.finding?.threads.some((k) => keys.includes(k)),
    )
    if (matches.length > 1) continue
    const existing = matches[0]
    const prior = existing?.finding
    const observedAt = Date.parse(primary.date)
    if (
      existing &&
      (!prior?.managed ||
        existing.status !== 'suggested' ||
        touched.has(existing.id) ||
        (primary.kind !== 'event' && observedAt < prior.observedAt))
    )
      continue
    if (kind === 'closed') {
      // Only a newer message in the actual conversation can retire a suggestion.
      if (
        !prior ||
        primary.kind !== 'mail' ||
        !primary.threadId ||
        !prior.threads.includes(thread(primary)) ||
        observedAt <= prior.observedAt ||
        primary.id === existing.sourceId
      )
        continue
      s.step(existing.id, 'A later message indicates this is settled. ' + context(action), {
        status: 'archived',
        finding: { ...prior, managed: false, sources: [citation(primary), ...prior.sources].slice(0, 6) },
      })
      touched.add(existing.id)
      changes.retired++
      continue
    }
    const finding: Finding = {
      kind,
      sources: items.map(citation),
      evidence: items.map((i) => ({
        thread: thread(i),
        revision: revision(i),
        outgoing: i.sentByMe && !i.inInbox,
      })),
      prepareOnCheck: Boolean(s.settings.prepare && j.scheduled && j.routine),
      threads: [...new Set([...keys, ...(prior?.threads || [])])].slice(0, 8),
      observedAt,
      revision: hash(...items.map(revision).sort()),
      managed: true,
    }
    if (prior?.revision === finding.revision) continue
    const priority = action.important || approaching(due, kind, zone, now)
    const fields = {
      sourceId: primary.id,
      finding,
      title: action.title,
      priority,
      due,
      prompt: prompt(primary, kind, outlook.has(primary.connectorId)),
      summary: context(action),
    }
    const task = existing
      ? s.step(existing.id, 'Updated from a connected source.', fields)!
      : s.put('tasks', { ...entity(), ...fields, status: 'suggested', channel: j.compose.channel, steps: [] })
    if (!existing) {
      tasks.push(task)
      changes.added.push(task)
    } else changes.updated++
    touched.add(task.id)
    if (priority && (!existing?.priority || existing.due !== due || prior?.kind !== kind))
      changes.urgent.push(task)
  }
  // Time can make yesterday's suggestion important even without a new message.
  for (const t of tasks) {
    if (
      !t.finding?.managed ||
      t.status !== 'suggested' ||
      t.priority ||
      touched.has(t.id) ||
      !t.finding.sources.every((i) => active.has(i.id)) ||
      !approaching(t.due, t.finding.kind, zone, now)
    )
      continue
    const next = s.step(t.id, 'The deadline is approaching.', {
      priority: true,
      finding: t.finding,
      summary: t.summary,
    })!
    changes.urgent.push(next)
    changes.updated++
  }
  if (rows.length) {
    for (const item of rows) {
      const id = key(j, item)
      delete previous[id]
      previous[id] = revision(item)
    }
    s.meta('observations', Object.fromEntries(Object.entries(previous).slice(-600)))
  }
  return changes
}

/** Reading a message does not start a draft. A read-only watch may find work
 * before the next scheduled check. Only that check can start preparation.
 * Enqueuing or editing clears managed, so an unchanged pass cannot start it twice. */
export function pendingPreparation(s: Store, j: Job, current: SourceItem[], outlook: Set<string>) {
  if (!s.settings.prepare || !j.scheduled || !j.routine || !['brief', 'checkin'].includes(j.mode)) return []
  const byId = new Map(current.map((i) => [i.id, i]))
  const zone = s.settings.timezone
  return s
    .all('tasks')
    .flatMap((task) => {
      const f = task.finding
      if (
        task.channel !== j.compose.channel ||
        task.status !== 'suggested' ||
        !f?.managed ||
        !f.prepareOnCheck ||
        f.kind === 'waiting' ||
        f.kind === 'commitment' ||
        !task.sourceId
      )
        return []
      const item = byId.get(task.sourceId)
      if (
        !item ||
        item.sentByMe ||
        outlook.has(item.connectorId) ||
        (item.kind !== 'mail' && item.kind !== 'event') ||
        !eligible(item, Date.now()) ||
        revision(item) !== f.evidence?.[0]?.revision
      )
        return []
      // A later, unclassified reply is a reason to wait, never permission
      // to draft the old request. The model may have ignored a cancellation.
      if (
        current.some(
          (i) =>
            i.kind === 'mail' &&
            f.threads.includes(thread(i)) &&
            !f.sources.some((ref) => ref.id === i.id) &&
            Date.parse(i.date) >= f.observedAt,
        )
      )
        return []
      return [{ task, item }]
    })
    .sort(
      ({ task: a }, { task: b }) =>
        Number(b.priority) - Number(a.priority) ||
        (dueTime(a.due, zone) ?? Infinity) - (dueTime(b.due, zone) ?? Infinity) ||
        a.createdAt - b.createdAt,
    )
    .slice(0, 2)
}
