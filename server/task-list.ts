import { z } from 'zod'
import {
  hasStartSource,
  taskDeadline,
  taskLabels,
  taskViews,
  type Message,
  type Task,
  type TaskList,
  type TaskView,
} from '../shared/app.ts'
import { isRemote } from '../shared/goals.ts'
import type { ModelRequest } from '../shared/providers.ts'
import { supersededReviews } from './attention.ts'
import type { Connectors } from './connectors/index.ts'
import { needsSources } from './lookup.ts'
import { workPriorities } from './memory/work.ts'
import { requestText } from './plugin-targets.ts'
import { malformedChoice } from './providers/wire.ts'
import { hash } from './proactive/assess.ts'
import { availableFindings } from './proactive/evidence.ts'
import { compareWork, workRank } from './proactive/order.ts'
import { AppError, type Job, type Store } from './store.ts'
import { activeChannel } from './memory/scope.ts'
import { currentTaskRequest } from './task-selection.ts'
import { zoned } from './time.ts'
import type { Stream } from './worker.ts'

const pageSize = 6
const labels: Record<TaskView, [string, string]> = {
  open: ['open task', 'open tasks'],
  suggested: ['suggested task', 'suggested tasks'],
  important: ['important task', 'important tasks'],
  review: ['task waiting for you', 'tasks waiting for you'],
  later: ['task saved for later', 'tasks saved for later'],
  done: ['resolved task', 'resolved tasks'],
  today: ['task due today', 'tasks due today'],
  overdue: ['overdue task', 'overdue tasks'],
}

export function latestList(s: Store, channel: string, before?: string) {
  const history = s.all('messages')
  const end = before ? history.findIndex((m) => m.id === before) : history.length
  if (end < 0) return
  const m = history.slice(0, end).findLast((m) => m.channel === channel && !m.internal)
  if (m?.role !== 'assistant' || m.status !== 'done' || m.edited) return
  const source = m.taskListOrigin ? s.get('messages', m.taskListOrigin) : m
  if (
    source?.channel === channel &&
    !source.internal &&
    !source.edited &&
    source.status === 'done' &&
    source.role === 'assistant' &&
    source.taskList
  )
    return {
      id: source.id,
      messageId: m.id,
      list: source.taskList,
      focus: m.taskFocus,
      offered: !!m.taskFocus && !!m.taskStartOffered && Date.now() - m.createdAt <= 10 * 60_000,
    }
}

/** The reader can see the linked evidence on the card. Keep excerpts out
 * of the chat transcript, quoted replies and subsequent model requests. */
export function describeTask(t: Task, position: number, zone: string, recommend = false): Partial<Message> {
  const f = t.finding
  const due = t.due && taskDeadline(t.due, zone)
  const reasons = [
    t.priority && 'It’s marked important.',
    due && 'It’s due ' + due + '.',
    t.status === 'review' && 'It’s ready for your review.',
    t.status === 'input' && 'It needs your input.',
  ].filter(Boolean)
  const open = t.status === 'suggested' || t.status === 'later'
  const help =
    open &&
    f &&
    hasStartSource(t) &&
    (f.kind !== 'prepare' || workRank(t, zone, Date.now()).eligible) &&
    (f.kind === 'prepare'
      ? 'I can prepare a meeting agenda.'
      : f.kind === 'waiting'
        ? 'I can outline what you’re waiting for and suggest a follow-up.'
        : f.kind === 'commitment'
          ? 'I can outline the next steps for this commitment.'
          : f.sources[0]?.kind === 'mail'
            ? 'I can draft a reply for your review.'
            : 'I can prepare the next steps.')
  const lead = recommend
    ? 'I’d start with #' + position + ' on this page.'
    : 'Task #' + position + ' · ' + taskLabels[t.status] + '.'
  const reason = f?.needsCheck
    ? 'New mail needs a check before starting.'
    : f && open
      ? {
          blocked: 'Someone is waiting on this work.',
          decision: 'The message asks for a decision.',
          request: 'I picked up a request for you.',
          prepare: 'You have a meeting to prepare for.',
          waiting: 'This was a follow-up you were waiting for.',
          commitment: 'I picked up a commitment in your earlier message.',
        }[f.kind]
      : undefined
  return {
    text: [lead, ...reasons, reason, help].filter(Boolean).join(' '),
    command: true,
    taskFocus: { id: t.id, updatedAt: t.updatedAt, position },
    ...(help && { taskStartOffered: true as const }),
  }
}

// This is a read of the workspace. No mailbox refresh or model-generated
// description is needed. Keep only references in the chat record so that
// titles from removed or moved tasks cannot reappear in an earlier chat.
export function taskPage(
  s: Store,
  kit: Pick<Connectors, 'list'>,
  j: Pick<Job, 'model'> & { compose: { channel: string } },
  view: TaskView,
  previous?: TaskList,
  now = Date.now(),
): Pick<Message, 'text' | 'command' | 'taskList'> {
  const zone = s.settings.timezone
  const today = zoned(now, zone).startOfDay()
  const tomorrow = today.add({ days: 1 }).epochMilliseconds
  const obsolete = supersededReviews(s)
  const tasks = s
    .all('tasks')
    .filter(
      (t) =>
        t.channel === j.compose.channel &&
        !t.routine &&
        !obsolete.has(t.id) &&
        t.status !== 'archived' &&
        (t.status !== 'suggested' || !!t.finding) &&
        (view === 'done') === (t.status === 'done'),
    )
  const available = availableFindings(s, kit, tasks, now)
  const attention = workPriorities(s, j.compose.channel, j.model)
  const ordered = tasks
    .flatMap((t) => {
      if (t.finding && !available.has(t.id)) return []
      const rank = workRank(t, zone, now, t.finding && attention(t.finding.sources))
      const { due, review } = rank
      if (
        (view === 'suggested' && t.status !== 'suggested') ||
        (view === 'later' && t.status !== 'later') ||
        (view === 'review' && !review) ||
        (view === 'important' && !t.priority) ||
        (view === 'today' && !(due >= today.epochMilliseconds && due < tomorrow)) ||
        (view === 'overdue' && !(due < now))
      )
        return []
      // Explicit list requests can still find quiet topics.
      return [{ t, rank }]
    })
    .sort(
      (a, b) =>
        (view === 'done'
          ? (b.t.resolvedAt ?? b.t.updatedAt) - (a.t.resolvedAt ?? a.t.updatedAt)
          : view === 'open'
            ? compareWork(a.rank, b.rank)
            : Number(b.rank.promoted) - Number(a.rank.promoted) ||
              Number(b.t.priority) - Number(a.t.priority) ||
              Number(b.rank.review) - Number(a.rank.review) ||
              a.rank.due - b.rank.due ||
              b.rank.observed - a.rank.observed) || a.t.id.localeCompare(b.t.id),
    )
  const all = ordered.map(({ t: { id, updatedAt } }) => ({ id, updatedAt }))
  const total = all.length
  const digest = hash(view, all)
  const changed = previous && previous.digest !== digest
  const offset = previous && !changed ? previous.offset + previous.rows.length : 0
  const rows = all.slice(offset, offset + pageSize)
  const taskList = { view, offset, total, rows, digest }
  const [one, many] = labels[view]
  const prefix = changed ? 'The list changed, so I started from the top. ' : ''
  const heading =
    total === 0
      ? 'I found no ' + many
      : total > pageSize
        ? 'Page ' + (offset / pageSize + 1) + ' of ' + Math.ceil(total / pageSize) + ' · ' + total + ' ' + many
        : total + ' ' + (total === 1 ? one : many)
  return { text: prefix + heading + ' in this chat.', taskList, command: true }
}

export function nextTaskPage(s: Store, kit: Pick<Connectors, 'list'>, id: string) {
  const m = s.need('messages', id)
  const { channel, taskList: list } = m
  const model = s.settings.model
  if (
    !list ||
    m.role !== 'assistant' ||
    m.status !== 'done' ||
    m.internal ||
    m.edited ||
    list.offset + list.rows.length >= list.total ||
    !activeChannel(s, channel) ||
    isRemote(model) ||
    s.all('messages').findLast((row) => row.channel === channel && !row.internal)?.id !== id
  )
    throw new AppError('Ask for the current task list again in chat.', 409)
  const page = taskPage(s, kit, { model, compose: { channel } }, list.view, list)
  return s.addMessage({ channel, role: 'assistant', ...page })
}

const choice = z.strictObject({ view: z.enum([...taskViews, 'more', 'next', 'none']) })
const parameters = z.toJSONSchema(choice, { target: 'draft-7' })
const classification = z.strictObject({
  intent: z.enum(['list', 'recommend', 'new', 'advice', 'named', 'other']),
  view: choice.shape.view,
})
const jsonSchema = z.toJSONSchema(classification, { target: 'draft-7' })
// A general question like "What's most urgent?" can be about the workspace.
// Check for a specific subject first, before asking the model to choose a view.
const topical = z.strictObject({ topic: z.string().max(220), ...classification.shape })
const topicSchema = z.toJSONSchema(topical, { target: 'draft-7' })
const description = [
  'Choose a list_tasks view for the current request alone. This reads the user’s existing OpenDawn tasks in this chat.',
  'First decide whether the user wants a count, list or ranking of work already tracked here. They need not say “task”.',
  'Use none for everything else, including one named task, personal advice, status reports, new suggestions, edits, an external app, explanations and plans for a particular project or topic.',
  'open = overall workload, priorities, outstanding work, what the user still needs to do.',
  'suggested = existing suggestions or things the assistant picked up. review = waiting for the user to review or provide input.',
  'important = explicitly marked important. later = saved for later. today = due today. overdue = past deadline. done = completed tasks as a group.',
  'next = pick a task to tackle first or the most urgent thing to do. more = next page only if previousView exists.',
  'Examples: “What’s left for me?” or “What needs doing?” → open. “Is my booking task done?” → none. “What should I do first?” or “What’s most urgent?” → next.',
  '“What should I do first to move house?” → none. “List my priorities for the launch” → none. “Are we done?” → none.',
].join(' ')

// Only a typed, stand-alone question can consult the task list. Broad
// questions about personal work can use the same selector even when they
// contain no task vocabulary. Leave follow-ups on another topic in chat.
function listRoute(s: Store, j: Job, text: string, previous?: TaskList) {
  if (
    !text ||
    text.length > 800 ||
    requestText(text) !== text ||
    /^(?:how (?!many\b|much\b)|why\b|explain\b|describe\b|teach\b|suppose\b|imagine\b|if\b|pretend\b|what if\b)/i.test(
      text,
    ) ||
    /\b(?:this week|last week|past week|yesterday|scheduled tasks|remind me|show me how)\b/i.test(text) ||
    /^(?:(?:can|could|would|will) you |please )*(?:make|create|add|edit|save|start|keep|move|mark|change|update|complete|finish|draft|prepare|put|record|capture|turn|suggest|brainstorm|queue|remove|delete)\b/i.test(
      text,
    )
  )
    return

  const asks =
    text.endsWith('?') ||
    /^(?:what|which|anything|something|any|show|pull|list|check|give|tell|bring|display|read|see|find|are|is|do|have|i(?:['’]d| want| need)|can|could|would|will|please|where|when|got|how many|how much|help me)\b/i.test(
      text,
    )
  const topic =
    /\b(?:tasks?|to[- ]?dos?|attention|priorit(?:y|ies)|action items?|pending|outstanding|overdue|on my (?:plate|list)|picked up|deal with|flagged|waiting (?:for|on) me|due today|my backlog|workload)\b/i.test(
      text,
    )
  if (topic && (asks || text.split(/\s+/).length <= 4)) return 'direct'
  if (previous && (asks || /^(?:and|more|next|the rest)\b/i.test(text))) return 'direct'

  if (
    !asks ||
    text.length > 220 ||
    (!/\b(?:i|me|my|mine|us|our|suggestions?)\b/i.test(text) &&
      !(
        j.model.provider === 'openai' &&
        /\b(?:urgent|needs?|prioriti[sz]e|outstanding|remaining|actionable)\b/i.test(text)
      )) ||
    /\b(?:new|more|other|another|different|some) suggestions?\b/i.test(text) ||
    /\b(?:that|them|it)\b/i.test(text) ||
    (!previous && /\b(?:this|these|those)\b/i.test(text))
  )
    return
  if (
    !s
      .all('tasks')
      .some(
        (t) =>
          t.channel === j.compose.channel &&
          !t.routine &&
          t.status !== 'archived' &&
          (t.status !== 'suggested' || t.finding),
      )
  )
    return
  const messages = s.all('messages')
  const prior = messages
    .slice(
      0,
      messages.findIndex((m) => m.id === j.input),
    )
    .findLast(
      (m) => m.channel === j.compose.channel && !m.internal && !m.introduction && !m.onboarding && !m.suggestion,
    )
  if (
    prior &&
    !prior.plan &&
    !prior.brief &&
    !prior.task &&
    !prior.command &&
    j.createdAt - prior.createdAt < 5 * 60_000
  )
    return
  return 'indirect'
}

export async function taskListTurn(s: Store, kit: Connectors, j: Job, stream: Stream, signal: AbortSignal) {
  if (
    !j.allowChatTools ||
    j.mode !== 'answer' ||
    j.pluginScope ||
    j.phone ||
    j.task ||
    j.routine ||
    j.scheduled ||
    j.scheduledBy ||
    j.handoffGuard ||
    j.extraContext ||
    j.threadOnly ||
    j.reference ||
    j.watchRequest ||
    j.goalThread ||
    j.research ||
    isRemote(j.model) ||
    needsSources(j)
  )
    return
  const raw = j.compose.text.trim()
  const prior = latestList(s, j.compose.channel, j.input)
  const previous = prior?.list
  const route = listRoute(s, j, raw, previous)
  if (!route || !currentTaskRequest(s, j)) return
  // A recent list can bias the selector towards its own rows even when
  // the person changed topics. Ask for the subject before choosing a view.
  const checkTopic =
    (route === 'indirect' && !/\b(?:i|me|my|mine|us|our|suggestions?)\b/i.test(raw)) ||
    (!!previous && j.model.provider === 'openai' && raw.length <= 220)
  const content = JSON.stringify({ request: raw, previousView: previous?.view })
  async function select(format: 'json' | 'tool') {
    const r: ModelRequest = {
      config: j.model,
      signal,
      thinking: false,
      maxTokens: 100,
      messages: [{ role: 'user', content }],
      ...(format === 'tool'
        ? {
            system:
              'Classify this request. Call list_tasks once with the best view, including none. Never answer the question yourself.',
            tools: [{ definition: { name: 'list_tasks', description, parameters } }],
          }
        : {
            responseFormat: 'json',
            jsonSchema: checkTopic ? topicSchema : jsonSchema,
            system: [
              ...(checkTopic
                ? [
                    'First extract topic. Copy the specific activity, subject or project mentioned in the question (e.g. "moving house", "building a website"). For any such topic use intent advice and view none. Use an empty topic string only for general workload, urgency or time, e.g. "What needs doing today?".',
                    'Task views, position references, deadlines and pagination like “Show more” have no specific topic. A previous view never overrides a change of subject.',
                  ]
                : []),
              'Return JSON only. Choose intent before view. list = retrieve or count existing local tasks, recommend = prioritise existing work.',
              'new = generate fresh ideas or suggestions. advice = instructions or evaluation. named = a specific task identified by name.',
              'other = anything else. Use view none unless intent is list or recommend.',
              description,
            ].join(' '),
          }),
    }
    const start = Date.now()
    let output = ''
    try {
      for await (const chunk of stream(r)) {
        signal.throwIfAborted()
        output += chunk
        if (output.length > 1024) return
      }
      signal.throwIfAborted()
      if (r.tools) return choice.safeParse(r.tools[0].call).data
      const result = (checkTopic ? topical : classification).safeParse(JSON.parse(output)).data
      if (!result) return
      if ('topic' in result && result.topic) return { view: 'none' as const }
      if (result.intent !== 'list' && result.intent !== 'recommend') return { view: 'none' as const }
      return { view: result.view }
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof SyntaxError || malformedChoice(error))) throw error
    } finally {
      s.countUsage(
        j.model,
        r.system.length + content.length,
        output.length + JSON.stringify(r.tools?.[0].call ?? {}).length,
        Date.now() - start,
      )
    }
  }
  // A constrained view is faster and more reliable for local OpenAI-compatible
  // models that otherwise write an answer instead of finishing a tool call.
  // For indirect questions, an uncertain classification leaves chat alone.
  const json = route === 'indirect' || j.model.provider === 'openai'
  let selected = await select(json ? 'json' : 'tool')
  if (!selected && route === 'direct' && currentTaskRequest(s, j)) selected = await select(json ? 'tool' : 'json')
  signal.throwIfAborted()
  if (!currentTaskRequest(s, j))
    return { text: 'The request or model changed. Ask again for the current list.', command: true }
  if (!selected) {
    if (route === 'indirect') return
    return {
      text: 'I couldn’t verify which task list to show. Ask for open, suggested or overdue tasks.',
      command: true,
    }
  }
  if (selected.view === 'none') return
  if (previous && latestList(s, j.compose.channel, j.input)?.messageId !== prior?.messageId)
    return { text: 'The list changed. Ask for a fresh list.', command: true }
  if (selected.view === 'next') {
    // A first-turn recommendation shows the actual page as well. The next
    // "start it" and "why #2?" both refer to rows the person could see.
    const page = prior ? undefined : taskPage(s, kit, j, 'open')
    const rows = previous?.rows ?? page?.taskList?.rows
    if (!rows?.length) return page ?? { text: 'There are no tasks on this page.', command: true }
    const tasks = rows.flatMap(({ id, updatedAt }, n) => {
      const t = s.get('tasks', id)
      return t &&
        t.channel === j.compose.channel &&
        t.updatedAt === updatedAt &&
        ['suggested', 'later', 'input', 'review'].includes(t.status) &&
        !t.finding?.needsCheck
        ? [{ t, position: n + 1 }]
        : []
    })
    const allowed = availableFindings(
      s,
      kit,
      tasks.map((item) => item.t),
      Date.now(),
    )
    const attention = workPriorities(s, j.compose.channel, j.model)
    const now = Date.now()
    const first = tasks
      .filter(({ t }) => !t.finding || allowed.has(t.id))
      .map(({ t, position }) => ({
        t,
        position,
        rank: workRank(t, s.settings.timezone, now, t.finding && attention(t.finding.sources)),
      }))
      .filter(({ rank }) => rank.eligible)
      .sort((a, b) => compareWork(a.rank, b.rank))[0]
    if (!first)
      return (
        page ?? {
          text: 'I couldn’t verify an open task to recommend on this page. Ask for your current open tasks.',
          command: true,
        }
      )
    const pick = describeTask(first.t, first.position, s.settings.timezone, true)
    if (first.rank.promoted) pick.text += ' It matches one of your work priorities.'
    return page ? { ...page, ...pick, text: page.text + ' ' + pick.text } : { ...pick, taskListOrigin: prior?.id }
  }
  if (selected.view === 'more') {
    if (!previous) return
    if (previous.offset + previous.rows.length >= previous.total)
      return { text: 'That was the last page of this list.', command: true }
    return taskPage(s, kit, j, previous.view, previous)
  }
  return taskPage(s, kit, j, selected.view)
}
