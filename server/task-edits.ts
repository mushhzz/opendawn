import { z } from 'zod'
import { hasStartSource, taskDeadline, type Task } from '../shared/app.ts'
import type { ModelRequest } from '../shared/providers.ts'
import { enqueue, newTask } from './intent.ts'
import { dataBlock } from './context.ts'
import type { Job, Store } from './store.ts'
import { readWhen, zoned } from './time.ts'
import { editActions, maxTaskEdits } from './task-selection.ts'
import { requestText } from './plugin-targets.ts'

type Tool = NonNullable<ModelRequest['tools']>[number]
const text = z.string().trim().min(2).max(220)
const when = z.string().trim().max(70).optional()
type EditAction = (typeof editActions)[number]
export const maxLinkedStarts = 3

/** A proposed immediate start cannot stand in for a delayed instruction. */
export function deferredStart(text: string, zone: string, now: number) {
  if (
    !/\b(?:start(?:ed)?|begin|handle|prepare|draft|repl(?:y|ies)|respond|work on|do|go ahead|proceed|take care of)\b/i.test(
      text,
    )
  )
    return false
  if (
    /\b(?:later|after|once|when|until|tonight|tomorrow|next (?:week|month|year)|this (?:evening|afternoon)|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|in \d+|at \d+)\b/i.test(
      text,
    )
  )
    return true
  const timing = readWhen(text.replace(/#\s*\d+/g, ' '), zone, now)
  return (
    !!timing &&
    (timing.timed
      ? timing.date > now + 60_000
      : zoned(timing.date, zone).toPlainDate().toString() > zoned(now, zone).toPlainDate().toString())
  )
}
const edits = z
  .object({
    changes: z
      .array(
        z
          .object({
            id: z.string(),
            action: z.enum(editActions),
            due: when,
            note: z.string().trim().max(220).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(maxTaskEdits),
  })
  .strict()
const unchanged = {
  text: 'I couldn’t verify that change. Which task and what update did you mean? I left your tasks unchanged.',
}

const clean = (value: string) => value.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()
const supplied = (j: Job, part: string) => clean(j.compose.text).includes(clean(part))

function deadline(j: Job, zone: string, phrase: string) {
  if (!phrase) return
  try {
    // Some local runtimes turn a relative day into an ISO timestamp even
    // when asked for a quote. Resolve a unique literal date on the server.
    // Never trust the model's arithmetic or choose between multiple dates.
    if (!supplied(j, phrase)) {
      if (!/^\d{4}-\d{2}-\d{2}(?:T[\d:.+Z-]+)?$/.test(phrase)) return
      const literal = readWhen(j.compose.text, zone, j.createdAt, true)
      if (
        !literal ||
        readWhen(j.compose.text.slice(literal.index + literal.matched.length), zone, j.createdAt, true)
      )
        return
      phrase = literal.matched
    }
    const parsed = readWhen(phrase, zone, j.createdAt, true)
    if (!parsed || parsed.range || !/^[\s,.!]*$/u.test(phrase.slice(parsed.index + parsed.matched.length))) return
    if (parsed.timed && !/\b(?:noon|midnight)\b|\d\s*(?:[ap]\.?m\.?|:\d\d)/i.test(phrase)) return
    return parsed.timed ? new Date(parsed.date).toISOString() : zoned(parsed.date, zone).toPlainDate().toString()
  } catch {
    return
  }
}

const generic = new Set(
  (
    'the this that with for before after please task tasks list due date today tomorrow yesterday ' +
    'will already have need needs you your yours mine done complete completed finished finish mark update move change save start ' +
    'add personal select choose book send review reply read from and now then was were are has had been later waiting'
  ).split(' '),
)
function topics(text: string) {
  return [...new Set((clean(text).match(/[\p{L}\p{N}]{3,}/gu) || []).filter((w) => !generic.has(w)))]
}

function sourceNote(j: Job, note: string | undefined) {
  if (!note) return
  if (supplied(j, note)) return note
  const excerpt = note.replace(/[.,!?]+$/u, '').trim()
  if (excerpt.length >= 2 && supplied(j, excerpt)) return excerpt
  // Small models sometimes drop articles or shorten a quote. Store only
  // the matching original sentence, never the proposed paraphrase.
  const terms = topics(note)
  if (terms.length < 2) return
  const sentences = j.compose.text
    .split(/(?<=[.!?])\s+/)
    .filter((s) => s.length <= 220 && terms.every((w) => topics(s).includes(w)))
  if (sentences.length === 1) return sentences[0]
}

export function unstarted(s: Store, j: Job) {
  const busy = new Set([...s.all('approvals'), ...s.all('jobs')].map((r) => r.task))
  return s
    .all('tasks')
    .filter(
      (t) =>
        t.channel === j.compose.channel &&
        !busy.has(t.id) &&
        !t.routine &&
        !t.goal &&
        !t.artifact &&
        !t.objective &&
        !t.attachments?.length &&
        (t.status === 'later' || (t.status === 'suggested' && !!t.finding)),
    )
}

export function taskEdits(request: ModelRequest, s: Store, j: Job, mode: 'edit' | 'report' | 'read') {
  const messages = s.all('messages')
  const prior = messages
    .slice(
      0,
      messages.findIndex((m) => m.id === j.input),
    )
    .findLast(
      (m) => m.channel === j.compose.channel && !m.internal && m.role === 'assistant' && m.status === 'done',
    )
  const links = [
    ...new Set([
      ...(prior?.plan || []),
      ...(prior?.brief?.items.flatMap((i) => (i.task ? [i.task] : [])) || []),
      ...(prior?.brief?.more || []),
    ]),
  ]
  const tasks = unstarted(s, j)
  if (mode === 'read')
    tasks.push(
      ...s.all('tasks').filter((t) => t.channel === j.compose.channel && t.status === 'done' && !t.routine),
    )
  const ordered = [
    ...new Set([...links.map((id) => tasks.find((t) => t.id === id)).filter((t): t is Task => !!t), ...tasks]),
  ]
  // The model selects the intent. Constrain the target independently to
  // distinct subjects in this turn, or a reference to the last linked list.
  const input = mode === 'read' ? requestText(j.compose.text) : j.compose.text
  const terms = topics(input)
  const matches = ordered
    .map((t) => ({ t, words: topics(t.title).filter((w) => terms.includes(w)) }))
    .filter((row) => row.words.length)
  const named = matches
    .filter((row) => row.words.some((w) => matches.filter((m) => m.words.includes(w)).length === 1))
    .map((row) => row.t)
  const reference = /\b(?:it|that|this|both|those|these|them|one|first|second|third|last|all|the tasks)\b/i
  // A new subject can also contain "one" or "it". Only accept an indirect
  // reference when it introduces no other subject.
  const refersBack =
    reference.test(input) &&
    terms.every(
      (w) =>
        reference.test(w) ||
        /^(?:again|both|all|two|three|instead|off|already|did|just|got|sorted|resolved|close|closed|finished|was|make|keep|put|list|work|ahead|never|anything|monday|tuesday|wednesday|thursday|friday|saturday|sunday|noon|next|week|hour|hours|deadline|earlier|later|the|tasks|unstarted)$/.test(
          w,
        ),
    )
  const candidates = matches.length ? named : refersBack ? ordered.filter((t) => links.includes(t.id)) : []
  if (candidates.length > maxTaskEdits) return
  if (!candidates.length) return
  const prompt = request.messages.at(-1)!
  const original = prompt.content
  const before = request.tools
  function readOnly() {
    request.tools = before
    request.system +=
      '\nNo task changes were made. Answer the user directly or acknowledge progress briefly. Later means saved and unstarted. Suggested means proposed. Only done means finished.'
    prompt.content =
      dataBlock(
        'Read-only task status',
        candidates.map(({ title, status, due }) => ({ title, status, due })),
      ) +
      (original === j.compose.text ? '\nUser request:\n' : '') +
      original
  }
  if (mode === 'read') return readOnly()
  return editChoices(request, s, j, candidates, { links, reported: mode === 'report', readOnly })
}

export function editChoices(
  request: ModelRequest,
  s: Store,
  j: Job,
  candidates: Task[],
  {
    links,
    reported,
    readOnly,
    positions,
  }: {
    links?: string[]
    reported?: boolean
    readOnly?: () => void
    positions?: string[]
  },
) {
  const actions: EditAction[] = reported ? ['complete', 'update'] : [...editActions]
  const ids = positions ?? candidates.map((_, i) => String(i + 1))
  const tool: Tool = {
    definition: {
      name: 'update_tasks',
      description:
        'Edit existing unstarted local tasks mentioned by the user. Use one changes array for all changes. save keeps an existing suggestion for later, complete marks it done, update changes a deadline or records a new fact, start begins a linked preparation for review. Never start for save, deadline or context changes. No reminders or sending. Only on a direct user instruction or a clear completion or deadline update. Never for hypothetical, quoted or negative statements, or questions about status.',
      parameters: {
        type: 'object',
        required: ['changes'],
        additionalProperties: false,
        properties: {
          changes: {
            type: 'array',
            minItems: positions?.length ?? 1,
            maxItems: positions?.length ?? maxTaskEdits,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'action'],
              properties: {
                id: { type: 'string', enum: ids },
                action: { type: 'string', enum: actions },
                due: {
                  type: 'string',
                  description: 'Exact date and time phrase copied from the current user text. Omit if unchanged.',
                },
                note: {
                  type: 'string',
                  description: 'Optional new context copied verbatim from the current user text.',
                },
              },
            },
          },
        },
      },
    },
  }
  request.tools = [...(request.tools || []), tool]
  const choices = candidates.map((t, i) => ({
    id: ids[i],
    title: positions ? undefined : t.title,
    status: t.status,
    due: t.due,
    canStart: hasStartSource(t),
    // A task named in this turn may never have appeared in the prior reply.
    // Sending "mentioned: false" can contradict the owner's explicit report.
    linkedInPriorReply: links?.includes(t.id) || undefined,
  }))
  const apply = () => {
    const result = edits.safeParse(tool.call)
    if (
      !result.success ||
      (positions && result.data.changes.length !== positions.length) ||
      result.data.changes.some((c) => !actions.includes(c.action)) ||
      new Set(result.data.changes.map((c) => c.id)).size !== result.data.changes.length ||
      (reported && !result.data.changes.some((c) => c.action === 'complete'))
    )
      return unchanged
    const zone = s.settings.timezone
    const starts = result.data.changes.filter((c) => c.action === 'start')
    if (
      starts.length &&
      (starts.length !== result.data.changes.length ||
        starts.length > (positions ? maxLinkedStarts : 1) ||
        deferredStart(j.compose.text, zone, j.createdAt))
    )
      return unchanged
    const confirmed = []
    const threads = new Set<string>()
    const sources = new Set<string>()
    const current = unstarted(s, j)
    for (const change of result.data.changes) {
      const selected = candidates[ids.indexOf(change.id)]
      const live = selected && current.find((t) => t.id === selected.id)
      // Some smaller models copy the date and omit the new context. For a
      // single short, multi-sentence update keep the user's original words.
      // A date-only edit should not replace a previously supplied note.
      const original = j.compose.text.trim()
      const note =
        !change.note &&
        change.action === 'update' &&
        change.due &&
        candidates.length === 1 &&
        original.length <= 220 &&
        /[.!?]\s+\p{L}/u.test(original)
          ? original
          : sourceNote(j, change.note)
      const due = change.due ? deadline(j, zone, change.due) : undefined
      if (
        !live ||
        live.updatedAt !== selected.updatedAt ||
        (change.due && !due) ||
        (change.note && !note) ||
        (change.action === 'update' && !due && !change.note) ||
        (change.action === 'complete' && due) ||
        (change.action === 'start' &&
          (!hasStartSource(live) ||
            due ||
            change.note ||
            live.finding.sources.some(({ id }) => sources.has(id)) ||
            live.finding.threads.some((id) => threads.has(id)) ||
            /\b(?:don['’]t start|do not start|unstarted|without starting)\b/i.test(j.compose.text)))
      )
        return unchanged
      if (change.action === 'start') {
        for (const id of live.finding!.threads) threads.add(id)
        for (const { id } of live.finding!.sources) sources.add(id)
      }
      confirmed.push({ task: live, action: change.action, due, note })
    }
    const reports = []
    for (const { task, action, due, note } of confirmed) {
      if (action === 'start') {
        enqueue(
          s,
          { channel: task.channel, text: task.prompt, sourceId: task.sourceId, task: task.id, intent: 'task' },
          { noInput: true, force: true },
        )
        reports.push('Started “' + task.title + '” for review.')
        continue
      }
      const label =
        action === 'complete'
          ? 'Marked “' + task.title + '” done.'
          : action === 'save'
            ? 'Saved “' + task.title + '” for later.'
            : 'Updated “' + task.title + '”.'
      const report = label + (due ? ' Due ' + taskDeadline(due, zone) + '.' : '')
      s.step(task.id, report, {
        ...(action === 'complete'
          ? { status: 'done' as const }
          : action === 'save'
            ? { status: 'later' as const }
            : {}),
        ...(due && { due }),
        ...(note && { userNote: note }),
        summary: task.summary,
      })
      reports.push(report)
    }
    return { text: reports.join('\n'), plan: confirmed.map((c) => c.task.id) }
  }
  function restrict(allowed: EditAction[]) {
    // The tool schema and the server-side validator share the same list.
    const selected = actions.filter((action) => allowed.includes(action))
    actions.splice(0, actions.length, ...selected)
    if (!actions.length) readOnly?.()
    return actions.length > 0
  }
  const current = () => {
    const live = unstarted(s, j)
    return candidates.every((t) => live.some((item) => item.id === t.id && item.updatedAt === t.updatedAt))
  }
  return { choices, apply, restrict, current }
}

/** A new task can only use the user's own text. It is saved without starting
 * inference, running a schedule or granting access to any connected service. */
export function captureTask(request: ModelRequest, s: Store, j: Job) {
  const tool: Tool = {
    definition: {
      name: 'add_task',
      description:
        'Only when explicitly asked to add one NEW unstarted task to the personal task list. Copy the action and optional due phrase directly from the latest user request. No execution, reminder or scheduling. Never call for advice, questions, suggestions, existing tasks or a previous list.',
      parameters: {
        type: 'object',
        required: ['action'],
        additionalProperties: false,
        properties: {
          action: { type: 'string', description: 'Verbatim task phrase from the user, without the deadline.' },
          due: { type: 'string', description: 'Verbatim deadline phrase, if any.' },
          note: { type: 'string', description: 'Optional verbatim context from the user.' },
        },
      },
    },
  }
  ;(request.tools ??= []).push(tool)
  return () => {
    const result = z
      .object({ action: text, due: when, note: z.string().trim().max(220).optional() })
      .strict()
      .safeParse(tool.call)
    if (!result.success) return unchanged
    const { action, due: phrase } = result.data
    const note = sourceNote(j, result.data.note)
    const zone = s.settings.timezone
    const due = phrase ? deadline(j, zone, phrase) : undefined
    if (!supplied(j, action) || (phrase && !due) || (result.data.note && !note)) return unchanged
    const existing = s
      .all('tasks')
      .find(
        (t) =>
          t.channel === j.compose.channel &&
          !['done', 'archived'].includes(t.status) &&
          (clean(t.prompt) === clean(action) || clean(t.title) === clean(action)),
      )
    if (existing) return { text: 'That task is already on your list.', plan: [existing.id] }
    const t = newTask(s, { channel: j.compose.channel, text: action, intent: 'task' }, 'later', 'Saved for later')
    s.patch('tasks', t.id, { due, userNote: note || undefined })
    return {
      text:
        'Saved “' +
        t.title +
        '” for later.' +
        (due ? ' Due ' + taskDeadline(due, zone) + '.' : '') +
        ' Nothing was started.',
      plan: [t.id],
    }
  }
}
