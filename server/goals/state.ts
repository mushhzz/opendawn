import type { Router } from 'express'
import { z } from 'zod'
import { AppError, entity, short, type Job, type Store } from '../store.ts'
import type { Compose, Message, Task } from '../../shared/app.ts'
import { selectedNotes } from './notes.ts'
import {
  isRemote,
  goalNoteLimit,
  goalCount,
  goalCreditLimit,
  isActiveGoal,
  type GoalCard,
  type GoalStep,
} from '../../shared/goals.ts'
import type { Worker } from '../worker.ts'
import type { BrowserReading } from '../../shared/browser.ts'
import { assertTabDestinations, pageReferences, selectedPages } from '../research-file.ts'
import { confirmSteps, draftSchema } from './plan.ts'
import { settings, id } from '../schema.ts'

export const goalLifetime = 24 * 60 * 60 * 1000
export function createGoal(s: Store, c: Compose, input: Message, task: Task, direct = false) {
  const model = s.settings.model
  const goal: GoalCard = {
    title: task.title,
    revision: 1,
    phase: 'planning',
    steps: [],
    model,
    planner: model,
    modelCalls: 0,
  }
  s.patch('messages', input.id, { task: task.id })
  const output = s.addMessage({
    channel: c.channel,
    task: task.id,
    role: 'assistant',
    text: '',
    model,
    goal,
    status: 'queued',
    activity: 'Making a plan',
  })
  s.patch('tasks', task.id, { goal: output.id })
  s.put('jobs', {
    ...entity(),
    state: 'queued',
    mode: 'goal',
    directGoal: direct || undefined,
    compose: { channel: c.channel, text: c.text, attachments: c.attachments, intent: 'goal' },
    model,
    task: task.id,
    input: input.id,
    output: output.id,
  })
  return output
}

export function loadGoal(s: Store, message: string) {
  const m = s.need('messages', message)
  const card = m.goal
  const j = s.jobForMessage(message)
  if (!card || !j || !j.task || j.mode !== 'goal' || j.task !== m.task || j.compose.channel !== m.channel)
    throw new AppError('This goal is no longer available.', 409)
  const task = s.need('tasks', j.task)
  if (task.goal !== message || task.channel !== m.channel)
    throw new AppError('Reopen this goal in its original channel.', 409)
  return { m, card, j, task }
}

export function ensureCurrent(s: Store, j: Job, revision: number, signal: AbortSignal) {
  signal.throwIfAborted()
  const current = loadGoal(s, j.output)
  if (current.j.id !== j.id || current.j.state !== 'running' || current.card.revision !== revision)
    throw new AppError('The plan has changed. This step was discarded.', 409)
  if (current.card.expiresAt && current.card.expiresAt <= Date.now())
    throw new AppError('The 24-hour run window ended.', 409)
  return current
}

export function nextModel(card: GoalCard) {
  const next = card.steps.find((step) => step.status !== 'done')
  return !card.steps.length ? card.planner : next?.kind === 'check' && card.reviewer ? card.reviewer : card.model
}

export function queue(s: Store, j: Job, card: GoalCard, summary: string, patch: Partial<Job> = {}) {
  const model = nextModel(card)
  s.patch('jobs', j.id, { state: 'queued', model, startedAt: undefined, ...patch })
  s.patch('messages', j.output, {
    status: 'queued',
    model,
    goal: card,
    text: '',
    activity: summary,
    error: undefined,
  })
  s.step(j.task, summary, { status: 'queued' })
}
export function blockGoal(s: Store, j: Job, error: string) {
  s.atomic(() => {
    const { card } = loadGoal(s, j.output)
    const steps = card.steps.map((step): GoalStep =>
      step.status === 'working' ? { ...step, status: 'failed', note: short(error, 350) } : step,
    )
    s.patch('jobs', j.id, { state: 'error' })
    s.patch('messages', j.output, {
      status: 'done',
      text: '',
      activity: undefined,
      goal: { ...card, revision: card.revision + 1, steps, phase: 'blocked', detail: short(error, 350) },
    })
    s.step(j.task, short(error, 190), { status: 'failed' })
  })
}

/** Release working copies when a goal is discarded. Existing drafts and
 * completed files remain available, with their usual separate review gates. */
export function cancelGoal(s: Store, j: Job, reason: string) {
  const { card } = loadGoal(s, j.output)
  if (!isActiveGoal(card.phase)) return
  s.stopJob(j)
  s.patch('jobs', j.id, { state: 'stopped', research: undefined, goalRecords: undefined })
  s.patch('messages', j.output, {
    status: 'done',
    activity: undefined,
    text: '',
    goal: {
      ...card,
      steps: card.steps.map((step): GoalStep =>
        step.status === 'working' ? { ...step, status: 'pending' } : step,
      ),
      phase: 'cancelled',
      revision: card.revision + 1,
      detail: reason,
      expiresAt: undefined,
    },
  })
  s.step(j.task, reason, { status: s.reviewStatus(j.task) || 'stopped' })
}

export function expireGoals(s: Store, now: number) {
  const expired = s.db
    .prepare("SELECT id FROM items WHERE kind='messages' AND json_extract(value,'$.goal.expiresAt')<=?")
    .all(now)
  if (expired.length)
    s.atomic(() => {
      for (const row of expired) {
        const job = s.jobForMessage(String(row.id))
        if (job?.mode === 'goal')
          cancelGoal(s, job, 'The 24-hour run window ended. Start a new goal to share fresh sources.')
      }
    })
}

const revision = z.number().int().positive()
const model = settings.shape.model.unwrap()
const start = z
  .object({
    action: z.literal('start'),
    revision,
    model,
    reviewer: model.optional(),
    revise: z.boolean().optional(),
    confirmOnline: z.literal(true).optional(),
    steps: z.array(draftSchema).min(1).max(9),
    connections: z.array(id).max(6).default([]),
    notes: z
      .array(z.object({ id, updatedAt: revision }).strict())
      .max(goalNoteLimit)
      .optional(),
    research: z.uuid().optional(),
  })
  .strict()
const command = z.discriminatedUnion('action', [
  start,
  z.object({ action: z.literal('pause'), revision }).strict(),
  z.object({ action: z.literal('cancel'), revision }).strict(),
  z
    .object({
      action: z.literal('resume'),
      revision,
      guidance: z.string().trim().max(1500).optional(),
      model: model.optional(),
      reviewer: model.nullable().optional(),
      confirmOnline: z.literal(true).optional(),
      dropNotes: z.literal(true).optional(),
      query: z
        .string()
        .trim()
        .max(160)
        .regex(/^[^\r\n\t]*$/)
        .optional(),
    })
    .strict(),
])
export function runCommand(
  w: Worker,
  message: string,
  raw: unknown,
  consume: (key: string) => BrowserReading | undefined,
) {
  const op = command.parse(raw)
  const s = w.store
  return s.atomic(() => {
    const { j, card, task } = loadGoal(s, message)
    if (op.revision !== card.revision)
      throw new AppError('This plan has changed. Review the current step and try again.', 409)
    if (!isActiveGoal(card.phase)) throw new AppError('This goal has ended.', 409)
    if (op.action === 'cancel') {
      cancelGoal(s, j, 'Goal cancelled. Finished work stays available.')
    } else if (op.action === 'pause') {
      if (!['queued', 'running'].includes(j.state)) throw new AppError('This goal is not running.', 409)
      s.stopJob(j)
    } else {
      const channel = s.need('channels', j.compose.channel)
      if (
        channel.archived ||
        !['main', 'channel'].includes(channel.kind) ||
        ['done', 'archived'].includes(task.status)
      )
        throw new AppError('Restore this task and channel before continuing.', 409)
      if (card.expiresAt && card.expiresAt <= Date.now())
        throw new AppError('Start a new goal to share fresh sources.', 409)
      if (card.modelCalls >= goalCreditLimit)
        throw new AppError('The request limit for this goal has been reached. Start a new goal.', 409)
      if (op.action === 'start') {
        if (card.phase !== 'ready' || j.state !== 'finished')
          throw new AppError('Wait for a plan before starting.', 409)
        if ((isRemote(op.model) || (op.reviewer && isRemote(op.reviewer))) && !op.confirmOnline)
          throw new AppError('Confirm where your goal, files and selected excerpts will be sent.')
        if (op.revise && (!op.reviewer || isRemote(op.model) || isRemote(op.reviewer)))
          throw new AppError('Automatic revisions require a local worker and local reviewer.')
        const steps = confirmSteps(op.steps)
        selectedNotes(s, op.notes)
        const web = steps.find((step) => step.kind === 'web')
        const sources = steps.find((step) => step.kind === 'sources')
        if (
          Boolean(sources) !== Boolean(op.connections.length) ||
          new Set(op.connections).size !== op.connections.length
        )
          throw new AppError('Choose the connections to search for this goal.')
        const connections = op.connections.map((id) => {
          const chosen = w.kit.list().find((c) => c.id === id && c.sources.some((kind) => kind !== 'tool'))
          if (!chosen || (chosen.apple && chosen.appleStatus !== 'connected'))
            throw new AppError('A source changed. Select connected apps again.', 409)
          return { id, name: chosen.name, createdAt: chosen.createdAt }
        })
        if (Boolean(web) !== Boolean(op.research))
          throw new AppError('Select web pages before starting this plan.')
        const research = op.research ? consume(op.research) : undefined
        if (web) {
          if (!research) throw new AppError('These excerpts expired or were already used. Select them again.', 409)
          assertTabDestinations(research, op.model, op.reviewer)
          const refs = pageReferences(research)
          if (!refs.length || refs.length !== selectedPages(research).length)
            throw new AppError('Choose distinct public source pages with different paths.')
          web.status = 'done'
          web.note = refs.length + ' selected ' + (refs.length === 1 ? 'page' : 'pages')
          web.completedAt = Date.now()
          s.patch('messages', j.output, { webSources: refs })
        }
        const next: GoalCard = {
          ...card,
          steps,
          connections,
          notes: op.notes?.length ? op.notes : undefined,
          revision: card.revision + 1,
          phase: 'running',
          expiresAt: Date.now() + goalLifetime,
          model: op.model,
          reviewer: op.reviewer,
          revise: op.revise || undefined,
          detail: undefined,
          estimatedCalls: goalCount(steps, !!op.reviewer),
        }
        queue(s, j, next, 'Starting the approved plan', { research })
      } else {
        if (card.phase !== 'paused' && card.phase !== 'blocked')
          throw new AppError('Pause the plan to steer it first.', 409)
        const pending = card.steps.find((step) => step.status !== 'done')
        if (op.query !== undefined && pending?.kind !== 'sources')
          throw new AppError('The search has already finished.', 409)
        if (!pending && op.reviewer) throw new AppError('Choose a reviewer when you start the plan.')
        if (pending?.kind === 'check' && op.model) throw new AppError('Only the final check is left.')
        const model = op.model || card.model
        const reviewer = op.reviewer === undefined ? card.reviewer : op.reviewer || undefined
        if (
          ((pending?.kind !== 'check' && isRemote(model)) || (reviewer && isRemote(reviewer))) &&
          !op.confirmOnline
        )
          throw new AppError('Confirm where your goal, files and selected excerpts will be sent.')
        assertTabDestinations(j.research, model, reviewer)
        const notes = op.dropNotes ? undefined : card.notes
        selectedNotes(s, notes)
        const instructions = op.guidance
          ? [...(card.instructions || []), op.guidance].slice(-5)
          : card.instructions
        const next: GoalCard = {
          ...card,
          notes,
          revision: card.revision + 1,
          instructions,
          detail: undefined,
          model,
          reviewer,
          planner: pending ? card.planner : model,
          phase: pending ? 'running' : 'planning',
          revise: (card.revise && reviewer && !isRemote(model) && !isRemote(reviewer)) || undefined,
          steps: card.steps.map((step): GoalStep => {
            if (step !== pending) return step
            return {
              ...step,
              instruction: op.query ?? step.instruction,
              status: 'pending',
              note: undefined,
              startedAt: undefined,
            }
          }),
        }
        queue(s, j, next, op.guidance ? 'Resuming with your instructions' : 'Resuming the unfinished step')
      }
    }
    return s.need('messages', message)
  })
}
export function registerGoals(api: Router, w: Worker, consume: (key: string) => BrowserReading | undefined) {
  api.post('/goals/:id', (req, res) => {
    const result = runCommand(w, req.params.id, req.body, consume)
    w.kick()
    res.json(result)
  })
}
