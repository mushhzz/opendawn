import { z } from 'zod'
import { taskViews, type Message, type TaskList, type TaskView } from '../shared/app.ts'
import { isRemote } from '../shared/goals.ts'
import type { ModelRequest } from '../shared/providers.ts'
import { supersededReviews } from './attention.ts'
import type { Connectors } from './connectors/index.ts'
import { needsSources } from './lookup.ts'
import { workPriorities } from './memory/work.ts'
import { requestText } from './plugin-targets.ts'
import { dueTime, hash } from './proactive/assess.ts'
import { availableFindings } from './proactive/evidence.ts'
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
    return { id: source.id, list: source.taskList }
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
      const due = dueTime(t.due, zone) ?? Infinity
      const review = t.status === 'input' || t.status === 'review'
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
      const promoted = t.finding && attention(t.finding.sources) === 'prioritize'
      return [{ t, due, rank: (promoted ? 4 : 0) + (t.priority ? 2 : 0) + Number(review) }]
    })
    .sort(
      (a, b) =>
        (view === 'done'
          ? (b.t.resolvedAt ?? b.t.updatedAt) - (a.t.resolvedAt ?? a.t.updatedAt)
          : b.rank - a.rank || a.due - b.due || b.t.updatedAt - a.t.updatedAt) || a.t.id.localeCompare(b.t.id),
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

const choice = z.strictObject({ view: z.enum([...taskViews, 'more', 'none']) })
const parameters = z.toJSONSchema(choice, { target: 'draft-7' })
const description = [
  'Read existing OpenDawn tasks in this chat. Choose open for general attention, outstanding work, priorities or to-do lists.',
  'suggested means tasks already proposed or picked up by the assistant, including a short query like “suggested tasks?”.',
  'review means waiting for input or review. important means explicitly marked important. later means saved for later.',
  'today and overdue filter by deadline. done means resolved. more means the next page of an existing list.',
  'Choose none for new ideas, examples, advice, a specific named task, edits, hypothetical or unrelated requests.',
].join(' ')

// Broad topic hint only. The model chooses whether and which view to show.
// Never send it the tasks, previous conversation or any connector content.
function listTopic(text: string, previous?: TaskList) {
  if (
    text.length > 800 ||
    requestText(text) !== text ||
    /^(?:how|why|explain|describe|teach|suppose|imagine|if|pretend)\b/i.test(text) ||
    /\b(?:this week|last week|past week|yesterday|scheduled tasks|remind me|show me how)\b/i.test(text)
  )
    return false
  if (previous && /\b(?:more|rest|others|next page|remaining)\b/i.test(text)) return true
  return (
    /\b(?:tasks?|to[- ]?dos?|attention|priorit(?:y|ies)|action items?|pending|outstanding|overdue|on my (?:plate|list)|picked up|deal with|flagged|waiting (?:for|on) me|due today|my backlog)\b/i.test(
      text,
    ) &&
    (/^(?:what|which|anything|something|any|show|pull|list|check|give|tell|bring|display|read|see|find|are|is|do|have|i(?:['’]d| want| need)|can|could|would|will|please|where|when|got)\b/i.test(
      text,
    ) ||
      !/\s/.test(text) ||
      text.split(/\s+/).length <= 4) &&
    !/^(?:(?:can|could|would|will) you |please )*(?:make|create|add|edit|save|start|keep|move|mark|change|update|complete|finish|draft|prepare|put|record|capture|turn|suggest|brainstorm|queue|remove|delete)\b/i.test(
      text,
    )
  )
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
  const previous = latestList(s, j.compose.channel, j.input)?.list
  if (!listTopic(raw, previous) || !currentTaskRequest(s, j)) return
  const system =
    'Classify this request. Call list_tasks once with the best view. Never answer the question yourself.'
  const content = JSON.stringify({ request: raw, previousView: previous?.view })
  const request: ModelRequest = {
    config: j.model,
    signal,
    thinking: false,
    maxTokens: 100,
    system,
    messages: [{ role: 'user', content }],
    tools: [{ definition: { name: 'list_tasks', description, parameters } }],
  }
  async function select(r: ModelRequest) {
    const start = Date.now()
    let output = ''
    for await (const chunk of stream(r)) {
      signal.throwIfAborted()
      output += chunk
      if (output.length > 1024) return
    }
    signal.throwIfAborted()
    const call = r.tools?.[0].call
    s.countUsage(
      j.model,
      r.system.length + content.length,
      output.length + JSON.stringify(call ?? {}).length,
      Date.now() - start,
    )
    if (r.tools) return call
    try {
      return JSON.parse(output)
    } catch {
      return
    }
  }
  let call = await select(request)
  if (call === undefined && currentTaskRequest(s, j)) {
    call = await select({
      ...request,
      tools: undefined,
      responseFormat: 'json',
      jsonSchema: parameters,
      system: 'Classify the request. Return only JSON with one view field. ' + description,
    })
  }
  signal.throwIfAborted()
  if (!currentTaskRequest(s, j))
    return { text: 'The request or model changed. Ask again for the current list.', command: true }
  const parsed = choice.safeParse(call)
  if (!parsed.success)
    return {
      text: 'I couldn’t verify which task list to show. Ask for open, suggested or overdue tasks.',
      command: true,
    }
  if (parsed.data.view === 'none') return
  if (parsed.data.view === 'more') {
    if (!previous) return
    if (previous.offset + previous.rows.length >= previous.total)
      return { text: 'That was the last page of this list.', command: true }
    return taskPage(s, kit, j, previous.view, previous)
  }
  return taskPage(s, kit, j, parsed.data.view)
}
