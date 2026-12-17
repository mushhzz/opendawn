import { taskDeadline, taskLabels, type Message, type Task, type TaskList } from '../shared/app.ts'
import { isRemote } from '../shared/goals.ts'
import type { ModelRequest } from '../shared/providers.ts'
import type { Connectors } from './connectors/index.ts'
import { requestText } from './plugin-targets.ts'
import { availableFindings } from './proactive/evidence.ts'
import type { Job, Store } from './store.ts'
import { editChoices, unstarted } from './task-edits.ts'
import { describeTask, latestList } from './task-list.ts'
import { currentTaskRequest, taskIntent, taskSelection } from './task-selection.ts'
import type { Stream } from './worker.ts'

const ordinals = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth']
const position =
  /#\s*(\d+)\b|\b(?:task|item|number|no\.?)\s*(\d+)\b|\b(\d+)(?:st|nd|rd|th)\b|\b(first|second|third|fourth|fifth|sixth|last)\b/gi
const plural = /\b(?:both|them|these|those|all|the tasks|the suggestions)\b/i
const singular = /\b(?:it|this|that)(?: one)?\b/i
const operation =
  /\b(?:start|begin|work on|take care of|handle|draft|reply|respond|prepare|mark|save|keep|add|make|move|update|change|set|finish(?:ed)?|complete[d]?|done|resolve[d]?|cross off|do)\b/i
const bareNumber =
  /^(?:(?:can|could|would|will) you |please )*(?:start|begin|mark|save|keep|finish|complete|do|handle)\s+(\d+)(?:\s+(?:done|for later|please|now))?[.!?]*$/i
// The intent model cannot verify a referent it hasn't seen. An ordinal
// modifying a new subject ("start the second chapter") is not a selection.
const context = new Set(
  (
    'a an the my this it that i we you me us and or of all both those these them on for as to with in from at by is was are were have has ' +
    'task tasks item items suggestion suggestions one ones list number please pls now just already instead today tomorrow next later go ahead yes okay ok ' +
    'can could will would should do did done start begin work take care handle draft reply respond prepare response email mark ' +
    'save keep add make move update set change finish finished complete completed resolved resolve cross off date deadline due ' +
    'monday tuesday wednesday thursday friday saturday sunday morning afternoon noon tonight pm am'
  ).split(' '),
)

function hasSubject(q: string) {
  if (bareNumber.test(q)) return false
  const rest = q.replace(position, ' ').replace(/\b\d{1,2}(?::\d\d)?\s*(?:am|pm)\b/gi, ' ')
  return rest
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.some((w) => !context.has(w))
}

/** Bind the reference before action routing. In particular "draft a reply
 * to #2" cannot fall through to an unscoped search for a recent email. */
export function listReference(s: Store, channel: string, text: string) {
  const q = requestText(text)
  if (q !== text.trim() || q.length > 600 || !q || /[@\n\r]|^(?:teach|imagine|suppose)\b/i.test(q)) return
  const numbered =
    /#\s*\d|\b(?:item|task|number|no\.?)\s*\d|\b(?:first|second|third|fourth|fifth|sixth|last|\d+(?:st|nd|rd|th)) (?:one|task|item|suggestion)s?\b/i.test(
      q,
    )
  if (
    !numbered &&
    !bareNumber.test(q) &&
    (!operation.test(q) || !(q.match(position) || plural.test(q) || singular.test(q)) || hasSubject(q))
  )
    return
  return latestList(s, channel)?.messageId
}

// Select the displayed positions before filtering by status. Reindexing an
// editable subset could turn "finish #2" into a change to a different task.
function positions(q: string, list: TaskList, focus?: Message['taskFocus']) {
  const { rows, total } = list
  const bare = bareNumber.exec(q)
  if (bare) return Number(bare[1]) > 0 && Number(bare[1]) <= rows.length ? [Number(bare[1])] : undefined
  const numbers = Array.from(q.matchAll(position), (m) => {
    const word = m[4]?.toLowerCase()
    return word === 'last' ? rows.length : word ? ordinals.indexOf(word) + 1 : Number(m[1] ?? m[2] ?? m[3])
  })
  if (numbers.length) {
    if (
      numbers.some((n) => n < 1 || n > rows.length) ||
      new Set(numbers).size !== numbers.length ||
      /\b(?:or|except|through|first (?:two|three|four|five)|last (?:two|three|four|five))\b|#\d+\s*[-–]/i.test(q)
    )
      return
    if (numbers.length === 1 && /\b(?:both|all)\b/i.test(q)) return
    return numbers
  }
  if (plural.test(q)) {
    if (rows.length !== total || (/\bboth\b/i.test(q) && rows.length !== 2)) return
    return rows.map((_, i) => i + 1)
  }
  if (singular.test(q)) {
    if (
      focus &&
      rows[focus.position - 1]?.id === focus.id &&
      rows[focus.position - 1]?.updatedAt === focus.updatedAt
    )
      return [focus.position]
    if (rows.length === 1) return [1]
  }
}

function status(tasks: Task[], zone: string) {
  return {
    text: tasks
      .map(
        (t) =>
          '“' + t.title + '” · ' + taskLabels[t.status] + (t.due ? ' · Due ' + taskDeadline(t.due, zone) : ''),
      )
      .join('\n'),
    plan: tasks.map((t) => t.id),
  }
}

/** Only the latest plain user message can supply an instruction. The model
 * sees the selected positions and status, never the original prompt or mail. */
export async function taskReferenceTurn(s: Store, kit: Connectors, j: Job, stream: Stream, signal: AbortSignal) {
  const bound = latestList(s, j.compose.channel, j.input)
  const q = j.compose.text.trim().replaceAll('’', "'")
  const reply = (value: Partial<Message>) => () => ({ ...value, command: true, taskListOrigin: bound?.id })
  const stale = reply({
    text: 'That list or task changed. Ask for a fresh list before making changes. I left your tasks unchanged.',
  })
  const clarify = reply({ text: 'Which task number did you mean? I left your tasks unchanged.' })
  if (
    !bound ||
    bound.messageId !== j.taskListId ||
    !j.allowChatTools ||
    j.pluginScope ||
    j.task ||
    j.phone ||
    j.mode !== 'answer' ||
    isRemote(j.model) ||
    !currentTaskRequest(s, j)
  )
    return stale
  const indexes = positions(q, bound.list, bound.focus)
  if (!indexes?.length) return clarify
  const tasks: Task[] = []
  for (const n of indexes) {
    const ref = bound.list.rows[n - 1]
    const t = s.get('tasks', ref.id)
    if (!t || t.channel !== j.compose.channel || t.status === 'archived' || t.updatedAt !== ref.updatedAt)
      return stale
    tasks.push(t)
  }
  const current = () => {
    if (!currentTaskRequest(s, j) || latestList(s, j.compose.channel, j.input)?.messageId !== bound.messageId)
      return false
    const available = availableFindings(s, kit, tasks, Date.now())
    return tasks.every(
      (t) => s.get('tasks', t.id)?.updatedAt === t.updatedAt && (!t.finding || available.has(t.id)),
    )
  }
  if (!current()) return stale
  const read = () =>
    reply(
      tasks.length === 1
        ? describeTask(tasks[0], indexes[0], s.settings.timezone)
        : status(tasks, s.settings.timezone),
    )
  if (
    !operation.test(q) ||
    /^(?:what|which|when|where|who|why|how|explain|describe|is|are|should|did|do i|have i|can i)\b/i.test(q) ||
    /\b(?:if|unless|never|not|without|don't|didn't|haven't|isn't|almost|nearly|partially|maybe|suppose|pretend|example|wish)\b/i.test(
      q,
    ) ||
    (q.endsWith('?') && !/^(?:(?:can|could|would|will) you|please)\b/i.test(q))
  )
    return read()
  if (/\b(?:send|forward|post|publish|pay|purchase|delete|archive|approve|schedule)\b/i.test(q))
    return reply({
      text: 'Open the task to review that action. I left your tasks unchanged.',
      plan: tasks.map((t) => t.id),
    })
  if (hasSubject(q)) return clarify
  const available = unstarted(s, j)
  if (!tasks.every((t) => available.some((row) => row.id === t.id))) return read()
  const allowed = await taskIntent(s, j, stream, signal)
  signal.throwIfAborted()
  if (!current()) return stale
  if (!allowed.length) return read()
  const request: ModelRequest = { config: j.model, signal, system: '', messages: [] }
  if (allowed.length > 1)
    return reply({ text: 'Please ask for one kind of change at a time. I left your tasks unchanged.' })
  const edits = editChoices(request, s, j, tasks, { positions: indexes.map(String) })
  const start =
    tasks.length === 1 &&
    !!tasks[0].finding &&
    !tasks[0].finding.needsCheck &&
    /\b(?:start|begin|work on|take care of|handle|draft|reply|respond|prepare|do)\b/i.test(q) &&
    (!/\b(?:reply|respond|draft)\b/i.test(q) || tasks[0].finding.sources[0]?.kind === 'mail')
  if (!edits.restrict(allowed.filter((action) => action !== 'start' || start)))
    return reply({
      text: 'I can start one linked suggestion at a time. Open the task to see what it needs.',
      plan: tasks.map((t) => t.id),
    })
  const selection = taskSelection(request, s, j, edits.choices)!
  const started = Date.now()
  let output = ''
  for await (const chunk of stream(request)) {
    signal.throwIfAborted()
    output += chunk
    if (output.length > 4096) return clarify
  }
  signal.throwIfAborted()
  s.countUsage(
    j.model,
    request.system.length + request.messages[0].content.length,
    output.length + JSON.stringify(selection.tool.call ?? {}).length,
    Date.now() - started,
  )
  if (!current() || !edits.current()) return stale
  if (selection.tool.call === undefined && !/^(?:none|no change)[.!]?$/i.test(output.trim()))
    await selection.recover(stream, signal)
  return () => {
    signal.throwIfAborted()
    if (!current() || !edits.current()) return stale()
    return reply(edits.apply())()
  }
}
