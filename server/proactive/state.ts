import type { EvidenceChange, Finding, Task } from '../../shared/app.ts'
import type { SourceItem } from '../../shared/connectors.ts'
import { citation } from '../context.ts'
import { singleSender } from '../connectors/mail.ts'
import { workBriefPolicy } from '../memory/work.ts'
import { entity, short, type Job, type Store } from '../store.ts'
import {
  assessmentLimit,
  dueTime,
  eligible,
  hash,
  revision,
  thread,
  changedSince,
  observedThrough,
  type Assessment,
} from './assess.ts'
import { routineMail } from './judgment.ts'

const hour = 3_600_000
export const observationLimit = 4096
const key = (j: Job, i: SourceItem) => hash(j.compose.channel, i.connectorId, i.id)
const seen = (s: Store) => s.getMeta<Record<string, string>>('observations', {})

/** Keep an unchanged row as context for new replies. No model call is needed
 * when all rows have already been considered. Never cache source text here. */
export function candidates(s: Store, j: Job, items: SourceItem[], now: number) {
  const previous = seen(s)
  const valid = items.filter((i) => eligible(i, now))
  const changed = (i: SourceItem) => previous[key(j, i)] !== revision(i)
  if (!valid.some(changed)) return []
  return valid.toSorted((a, b) => Number(changed(b)) - Number(changed(a))).slice(0, assessmentLimit)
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
  reviews: Map<string, EvidenceChange>
  updated: number
  retired: number
}

const anchor = (finding: Finding) => finding.evidence?.[0]?.thread || finding.threads[0]

// A reply from a new participant is a reason to check the conversation. Only
// the owner or the original correspondent can settle an inbound request.
function canSettle(finding: Finding, reply: SourceItem) {
  if (reply.sentByMe) return true
  const key = thread(reply)
  const index = finding.evidence?.findIndex((e) => e.thread === key) ?? finding.threads.indexOf(key)
  if (finding.evidence?.[index]?.outgoing) return true
  const from = singleSender(reply.from)?.toLowerCase()
  return !!from && from === singleSender(finding.sources[index]?.from)?.toLowerCase()
}

/** Keep supporting conversations across inbox pages. Only records that were
 * already part of the same task may carry over. Starting the task reads the
 * signed sources again and rechecks the current grants. */
function group(items: SourceItem[], prior?: Finding) {
  const entries: { source: Finding['sources'][number]; proof: NonNullable<Finding['evidence']>[number] }[] =
    items.map((item) => ({
      source: citation(item),
      proof: { thread: thread(item), revision: revision(item), outgoing: item.sentByMe && !item.inInbox },
    }))
  if (prior?.evidence)
    for (const [i, proof] of prior.evidence.entries()) {
      const source = prior.sources[i]
      if (!source || source.kind !== 'mail' || proof.thread === anchor(prior)) continue
      const index = entries.findIndex((e) => e.proof.thread === proof.thread)
      if (index === -1 && entries.length < 5) entries.push({ source, proof })
      else if (index > 0 && Date.parse(source.date) > Date.parse(entries[index].source.date))
        entries[index] = { source, proof }
    }
  const evidence = entries.map((e) => e.proof)
  return {
    sources: entries.map((e) => e.source),
    evidence,
    revision: hash(...evidence.map((e) => e.revision).sort()),
  }
}

/** Keep the original task destination when a related sender answers first,
 * an action was unclear, or two messages have the same provider time. */
function holdSuggestion(s: Store, task: Task, updates: SourceItem[]) {
  const f = task.finding!
  const sources = [...f.sources]
  const evidence = [...(f.evidence || [])]
  let needsCheck = f.needsCheck
  for (const update of updates) {
    const key = thread(update)
    if (!needsCheck || Date.parse(update.date) > Date.parse(needsCheck.source.date))
      needsCheck = { source: citation(update), thread: key }
    if (key === anchor(f)) continue
    const index = evidence.findIndex((e) => e.thread === key)
    if (index < 1 || Date.parse(update.date) <= Date.parse(sources[index].date)) continue
    if (singleSender(update.from)?.toLowerCase() !== singleSender(sources[index].from)?.toLowerCase()) continue
    sources[index] = citation(update)
    evidence[index] = { thread: key, revision: revision(update), outgoing: update.sentByMe && !update.inInbox }
  }
  const stamp = evidence.length ? hash(...evidence.map((e) => e.revision).sort()) : f.revision
  if (f.needsCheck === needsCheck && stamp === f.revision) return
  s.step(task.id, 'New mail needs a check before drafting.', {
    summary: task.summary,
    finding: { ...f, sources, evidence, revision: stamp, needsCheck, prepareOnCheck: false },
  })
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
  const changes: Changes = { added: [], urgent: [], reviews: new Map(), updated: 0, retired: 0 }
  const previous = seen(s)
  const zone = s.settings.timezone
  const policy = workBriefPolicy(s, j.compose.channel, j.model)
  const active = new Map(current.map((i) => [i.id, i]))
  const tasks = s.all('tasks').filter((t) => t.channel === j.compose.channel && t.sourceId)
  changes.reviews = flagNewReplies(s, tasks, current, actions, now)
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
    if (primary.kind === 'mail') {
      const key = thread(primary)
      if (prior && (key !== anchor(prior) || (primary.id !== existing.sourceId && observedAt <= prior.observedAt)))
        continue
      if (prior?.needsCheck?.thread === key && observedAt <= Date.parse(prior.needsCheck.source.date)) continue
      if (current.some((i) => i.id !== primary.id && thread(i) === key && Date.parse(i.date) >= observedAt))
        continue
      if (
        prior &&
        kind !== 'closed' &&
        primary.id !== existing.sourceId &&
        !primary.sentByMe &&
        !prior.evidence?.[0]?.outgoing &&
        singleSender(primary.from)?.toLowerCase() !== singleSender(prior.sources[0].from)?.toLowerCase()
      )
        continue
    }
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
        anchor(prior) !== thread(primary) ||
        !canSettle(prior, primary) ||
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
      ...group(items, prior),
      prepareOnCheck: Boolean(s.settings.prepare && j.scheduled && j.routine),
      threads: [...new Set([...keys, ...(prior?.threads || [])])].slice(0, 8),
      observedAt,
      managed: true,
    }
    if (prior?.needsCheck && observedAt <= prior.observedAt) {
      finding.needsCheck = prior.needsCheck
      finding.prepareOnCheck = false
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
    const changed = !existing || existing.due !== due || prior?.kind !== kind || (priority && !existing.priority)
    if (policy.interrupt(items, { changed, urgent: priority, kind })) changes.urgent.push(task)
  }
  // Time can make yesterday's suggestion important even without a new message.
  for (const original of tasks) {
    const t = touched.has(original.id) ? s.need('tasks', original.id) : original
    if (!t.finding?.managed || t.status !== 'suggested') continue
    const updates = current.filter((row) => !row.promotion && changedSince(t, row))
    if (updates.length) {
      // A cancellation or an ambiguous reply may leave a later page before
      // the next check. Never prepare the older request just because it did.
      holdSuggestion(s, t, updates)
      continue
    }
    if (
      t.finding.needsCheck ||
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
    if (policy.interrupt(t.finding.sources, { changed: true, urgent: true, kind: t.finding.kind }))
      changes.urgent.push(next)
    changes.updated++
  }
  if (rows.length) {
    for (const item of rows) {
      const id = key(j, item)
      delete previous[id]
      previous[id] = revision(item)
    }
    s.meta('observations', Object.fromEntries(Object.entries(previous).slice(-observationLimit)))
  }
  return changes
}

/** A tracked conversation can change after the task is started or edited.
 * Preserve user text, recipients, state and signatures. Each review has its own
 * high-water marks, so acknowledging one cannot acknowledge a different draft. */
export function flagNewReplies(
  s: Store,
  tasks: Task[],
  current: SourceItem[],
  actions: Assessment[],
  now: number,
) {
  const changes = new Map<string, EvidenceChange>()
  const mail = current.filter((i) => i.kind === 'mail' && i.threadId && !i.promotion)
  if (!mail.length) return changes
  const tracked = new Map(
    tasks.filter((t) => t.finding && !['done', 'archived'].includes(t.status)).map((t) => [t.id, t]),
  )
  for (const approval of s.all('approvals')) {
    const action = approval.action
    if (
      !approval.task ||
      !['pending', 'later', 'running'].includes(approval.state) ||
      (action.type !== 'send_email' && action.type !== 'draft_email')
    )
      continue
    const task = tracked.get(approval.task)
    if (!task?.finding || task.channel !== approval.channel) continue
    const finding = task.finding
    const prior = approval.evidenceChange || approval.reviewedEvidence
    const next = mail
      .filter((i) => {
        if (!changedSince(task, i)) return false
        const key = thread(i)
        const at = approval.checkedThrough?.[key]
        if (at === undefined || Date.parse(i.date) > at) return true
        if (Date.parse(i.date) < at) return false
        const known = approval.checkedIds?.[key]
        // At saturation the review is already held for ambiguous ordering.
        return (
          !prior?.sources.some((v) => v.id === i.id) &&
          (!known || (known.length < 32 && !known.includes(hash(i.id))))
        )
      })
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    if (!next.length) continue
    const checkedThrough = { ...approval.checkedThrough }
    const checkedIds = { ...approval.checkedIds }
    const conflicts = new Set(prior?.conflicts)
    const newest = new Map<string, SourceItem>()
    for (const row of next) {
      const key = thread(row)
      const at = Date.parse(row.date)
      if (at < checkedThrough[key]) continue
      if (at === checkedThrough[key]) {
        if (newest.get(key)?.id === row.id) continue
        conflicts.add(key)
        const last = prior?.sources.find((_, n) => prior.threads[n] === key)
        const known = checkedIds[key] || (last ? [hash(last.id)] : [])
        checkedIds[key] = [...new Set([...known, hash(row.id)])].slice(0, 32)
      } else {
        if (at === observedThrough(finding, key)) conflicts.add(key)
        else conflicts.delete(key)
        checkedIds[key] = [hash(row.id)]
      }
      if (!newest.has(key)) newest.set(key, row)
      checkedThrough[key] = at
    }
    const recipient = action.to.length === 1 ? action.to[0].toLowerCase() : undefined
    const targets = new Set(
      finding.sources.flatMap((ref, n) =>
        ref.kind === 'mail' && recipient && singleSender(ref.from)?.toLowerCase() === recipient
          ? [finding.evidence?.[n]?.thread || finding.threads[n]]
          : [],
      ),
    )
    const target =
      action.type === 'send_email' && action.reply
        ? hash(action.connectorId, 'mail', action.reply.threadId)
        : targets.size === 1
          ? [...targets][0]
          : undefined
    const reply = target && newest.get(target)
    const settled =
      !!reply &&
      !conflicts.size &&
      canSettle(finding, reply) &&
      actions.some((a) => a.kind === 'closed' && a.items[0] === reply)
    const merged = new Map([...newest].map(([key, row]) => [key, citation(row)]))
    prior?.threads.forEach((key, n) => {
      if (!merged.has(key)) merged.set(key, prior.sources[n])
    })
    const sentIds = new Set([
      ...(prior?.sent || []),
      ...next.filter((row) => row.sentByMe && !row.inInbox).map((row) => row.id),
    ])
    const sources = [...merged.values()].slice(0, 8)
    const sent = sources.map((row) => row.id).filter((id) => sentIds.has(id))
    const change: EvidenceChange = {
      at: now,
      settled,
      sources,
      threads: [...merged.keys()].slice(0, 8),
      ...(conflicts.size && { conflicts: [...conflicts] }),
      ...(sent.length && { outgoing: true, sent }),
    }
    s.patch('approvals', approval.id, { evidenceChange: change, checkedThrough, checkedIds })
    if (!changes.has(task.id)) {
      const text =
        settled && target === anchor(finding)
          ? 'A later reply suggests this is settled. Review the draft before continuing.'
          : 'New mail arrived about this draft. Check the update before continuing.'
      s.step(task.id, text, { finding: task.finding })
      changes.set(task.id, change)
    }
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
  const policy = workBriefPolicy(s, j.compose.channel, j.model)
  const ordered = s
    .all('tasks')
    .flatMap((task) => {
      const f = task.finding
      if (
        task.channel !== j.compose.channel ||
        task.status !== 'suggested' ||
        !f?.managed ||
        f.needsCheck ||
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
        routineMail(item) ||
        outlook.has(item.connectorId) ||
        (item.kind !== 'mail' && item.kind !== 'event') ||
        !eligible(item, Date.now()) ||
        revision(item) !== f.evidence?.[0]?.revision
      )
        return []
      // A later, unclassified reply is a reason to wait, never permission
      // to draft the old request. The model may have ignored a cancellation.
      if (current.some((i) => changedSince(task, i))) return []
      return [{ task, item }]
    })
    .sort(
      ({ task: a }, { task: b }) =>
        Number(b.priority) - Number(a.priority) ||
        (dueTime(a.due, zone) ?? Infinity) - (dueTime(b.due, zone) ?? Infinity) ||
        a.createdAt - b.createdAt,
    )
  return policy.rank(ordered, ({ task }) => task.finding!.sources.map((i) => byId.get(i.id) || i)).slice(0, 2)
}
