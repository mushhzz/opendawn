import { taskLabels, type BriefItem, type Message } from '../shared/app.ts'
import { lookupWindow } from './calendar-query.ts'
import { Temporal } from '@js-temporal/polyfill'
import { short, type Job, type Store } from './store.ts'
import { visibleTasks } from './context.ts'
import { supersededReviews } from './attention.ts'

const period = /\b(today|yesterday|this week|last week|(?:the )?past (?:week|seven days|7 days))$/i
const direct =
  /^(?:(?:(?:can|would|could) you|please)\s+)*(?:(?:list|summari[sz]e|recap|show(?: me)?|remind me (?:of|about)|give me (?:a |an )?(?:list|recap|summary) of)\s+(?:all )?(?:my (?:commitments|promises)|what i (?:promised|committed to|agreed to(?: do)?)|the commitments i made)|what (?:did i (?:promise|commit to|agree to(?: do)?)|(?:have i|i['’]ve) (?:promised|committed to|agreed to(?: do)?)|(?:are|were) my commitments)|which commitments did i make|my commitments)$/i

/** Narrow opt-in language. Do not turn a question about a person, document or
 * mailbox into a sweep of workspace history. */
export function commitmentPeriod(text: string) {
  const control = text.trim().replace(/[.!?]+$/, '')
  const range = control.match(period)?.[1]
  if (!direct.test(control.replace(period, '').trim())) return
  return range?.toLowerCase() || 'this week'
}

const segments = new Intl.Segmenter('en', { granularity: 'sentence' })
export function promises(text: string) {
  if (
    /^\s*(?:write|draft|reply|imagine|assume|pretend|example|say|quote|translate|summari[sz]e|role[- ]?play|make|compose|create|email|generate|rewrite|send|please (?:write|create|send))/i.test(
      text,
    )
  )
    return []
  const items: string[] = []
  let code = false
  for (const line of text.slice(0, 10000).split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      code = !code
      continue
    }
    if (code || /^\s*(?:>|["“'‘])/.test(line)) continue
    for (const { segment } of segments.segment(line)) {
      const sentence = segment.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, '')
      if (
        !/^(?:(?:ok(?:ay)?|yes|agreed|sure|also|and),?\s+)?i(?:['’]ll| will|(?:['’]ve| have)? (?:agreed|committed|promised)(?: to)?| am going to)\s+\S/i.test(
          sentence,
        )
      )
        continue
      if (/\?|(?:^|\s)(?:not|never|maybe|might|perhaps|if|unless|hypothetically)(?:\s|[.,;]|$)/i.test(sentence))
        continue
      items.push(short(sentence, 250))
      if (items.length === 4) return items
    }
  }
  return items
}

function timeFilter(range: string, zone: string, now: number) {
  const { from, until } = lookupWindow(range, zone, now)
  const start = Temporal.PlainDate.from(from).toZonedDateTime(zone).epochMilliseconds
  const end = Temporal.PlainDate.from(until).toZonedDateTime(zone).epochMilliseconds
  return (at: number) => at >= start && at <= now && at < end
}

/** The first-run weekly review is a report of actual task state. No model
 * inference, source lookups or guesses about what a person has finished. */
function taskReview(store: Store, j: Job, now: number) {
  const q = j.compose.text
    .trim()
    .replace(/^(?:(?:please|can you|would you|could you) )+/i, '')
    .replace(/[.!?]+$/, '')
  const ask = q.replace(period, '').trim()
  const open =
    /^(?:list|show(?: me)?|what are|summari[sz]e|recap) (?:all )?my (?:open|active|outstanding|pending|unresolved) tasks$/i.test(
      q,
    )
  const both =
    /^(?:list|show(?: me)?) my open tasks and (?:summari[sz]e|list|show(?: me)?) what i (?:finished|completed|resolved)$/i.test(
      ask,
    )
  const done =
    /^(?:what (?:did i|tasks did i) (?:finish|resolve|complete)|(?:list|show(?: me)?|summari[sz]e) (?:my (?:completed|resolved) tasks|what i (?:finished|completed|resolved)))$/i.test(
      ask,
    )
  if (!open && !done && !both) return
  const { history, timezone: zone } = store.settings
  const when = q.match(period)?.[1]?.toLowerCase() || 'this week'
  const inRange = timeFilter(when, zone, now)
  const old = supersededReviews(store)
  const rows = visibleTasks(store, j).filter((t) => !old.has(t.id) && (history || t.channel === j.compose.channel))
  const working = rows
    .filter((t) => t.status !== 'done')
    .sort(
      (a, b) =>
        Number(b.priority) - Number(a.priority) ||
        Number(b.status === 'input') - Number(a.status === 'input') ||
        b.updatedAt - a.updatedAt,
    )
  const complete = rows
    .filter((t) => t.status === 'done' && inRange(t.resolvedAt ?? t.updatedAt))
    .sort((a, b) => (b.resolvedAt ?? b.updatedAt) - (a.resolvedAt ?? a.updatedAt))
  const date = new Intl.DateTimeFormat('en-AU', {
    timeZone: zone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
  const counts = []
  if (!done) counts.push(working.length + ' open ' + (working.length === 1 ? 'task' : 'tasks'))
  if (!open) counts.push(complete.length + ' resolved ' + when)
  const clipped = (!done && working.length > 10) || (!open && complete.length > 10)
  const items: BriefItem[] = [...(!done ? working.slice(0, 10) : []), ...(!open ? complete.slice(0, 10) : [])].map(
    (t) => ({
      task: t.id,
      status: t.status,
      title: short(t.title, 96),
      detail:
        t.status === 'done'
          ? 'Resolved ' + date.format(t.resolvedAt ?? t.updatedAt)
          : taskLabels[t.status] + (t.priority ? ' · Important' : ''),
    }),
  )
  const calendar =
    '**' +
    counts.join(' · ') +
    '**' +
    (history ? '' : ' Only this conversation was checked.') +
    (clipped ? ' Showing up to ten tasks per group.' : '')
  return {
    text: [calendar, ...items.map((i) => '- ' + i.title + ' · ' + i.detail)].join('\n'),
    command: true,
    brief: { calendar, items },
    link: { type: 'tasks' as const },
  }
}

/** Build a literal, linked recap. Explicit statements and tracked tasks are
 * separate evidence. A request to OpenDawn is not proof that a user promised it. */
export function recap(store: Store, j: Job, now = Date.now()): Partial<Message> | undefined {
  const c = j.compose
  if (
    j.mode !== 'answer' ||
    j.goalThread ||
    c.attachments?.length ||
    c.sourceId ||
    c.quote ||
    c.past ||
    j.reference ||
    c.skill
  )
    return
  const range = commitmentPeriod(c.text)
  if (!range) return taskReview(store, j, now)
  const { timezone: zone, history } = store.settings
  const inPeriod = timeFilter(range, zone, now)
  const channels = new Set(
    store
      .all('channels')
      .filter((ch) => !ch.archived && ch.kind !== 'session' && (history || ch.id === c.channel))
      .map((ch) => ch.id),
  )
  const statements: BriefItem[] = []
  const date = new Intl.DateTimeFormat('en-AU', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: zone,
  })
  const seen = new Set<string>()
  for (const message of store.all('messages').reverse()) {
    if (
      !channels.has(message.channel) ||
      message.id === j.input ||
      message.role !== 'user' ||
      message.status !== 'done' ||
      message.command ||
      message.memoryControl ||
      message.internal ||
      message.quote ||
      !inPeriod(message.createdAt)
    )
      continue
    for (const sentence of promises(message.text)) {
      if (seen.has(sentence)) continue
      seen.add(sentence)
      statements.push({ title: date.format(message.createdAt), detail: sentence, message: message.id })
    }
    if (statements.length >= 12) break
  }
  const obsolete = supersededReviews(store)
  const tasks = visibleTasks(store, j)
    .filter((t) => channels.has(t.channel) && !obsolete.has(t.id) && !t.sourceId && inPeriod(t.createdAt))
    .slice(0, 6)
    .map((t) => ({
      task: t.id,
      status: t.status,
      title: short(t.title, 72),
      detail: 'Task · ' + taskLabels[t.status],
    }))
  const items = [...statements.slice(0, 12), ...tasks]
  const label = range[0].toUpperCase() + range.slice(1)
  const detail = statements.length
    ? 'Recent first-person commitments in your messages' + (tasks.length ? ' and tasks you started.' : '.')
    : 'I found no explicit commitments in your messages.' +
      (tasks.length ? ' Here are the tasks you started.' : '')
  const scope = history ? '' : ' Only this conversation was checked.'
  const calendar = '**' + label + '** · ' + detail + scope
  const text = [calendar, ...items.map((i) => '- ' + i.title + ' · ' + i.detail)].join('\n')
  return { text, brief: { calendar, items }, command: true }
}
