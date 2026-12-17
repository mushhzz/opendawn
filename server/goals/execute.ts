import { ZodError } from 'zod'
import {
  goalCount,
  goalCreditLimit,
  stepTitle,
  isRemote,
  sameModel,
  type GoalStep,
  type GoalCard,
} from '../../shared/goals.ts'
import type { Message } from '../../shared/app.ts'
import { AppError, errorText, short, type Job } from '../store.ts'
import { assertTabDestinations, attributeDocument } from '../research-file.ts'
import { citation } from '../context.ts'
import { writeArtifact } from '../files.ts'
import { prepare } from '../reviews.ts'
import { emailRecipients } from '../recipients.ts'
import type { Worker, Stream } from '../worker.ts'
import { collect, inspectResults, produce, type Generated } from './produce.ts'
import { gather, assertConnections } from './material.ts'
import { blockGoal, ensureCurrent, loadGoal, queue, cancelGoal, goalLifetime } from './state.ts'
import { activeChannel } from '../memory/scope.ts'
import { preparePlan, planFormat, planGuide, chatPlanFormat, chatPlanGuide } from './plan.ts'

function info(error: unknown) {
  if (error instanceof ZodError)
    return 'The model returned an incomplete or invalid response. Try a more specific instruction.'
  return errorText(error)
}

function jobStream(w: Worker, j: Job, card: GoalCard, signal: AbortSignal): Stream {
  const s = w.store
  return async function* (params) {
    const { m, card: live } = ensureCurrent(s, j, card.revision, signal)
    assertConnections(w, live)
    assertTabDestinations(j.research, params.config)
    if (live.modelCalls >= goalCreditLimit)
      throw new AppError('This goal has reached its request limit. Start a new goal.')
    card.modelCalls = live.modelCalls + 1
    s.patch('messages', m.id, { goal: { ...live, modelCalls: card.modelCalls } })
    const started = Date.now()
    const input = params.system.length + params.messages.reduce((count, m) => count + m.content.length, 0)
    let length = 0
    try {
      for await (const chunk of w.stream(params)) {
        signal.throwIfAborted()
        length += chunk.length
        yield chunk
      }
    } finally {
      // A late stream cannot append usage or content to a reset workspace.
      if (!signal.aborted && s.get('jobs', j.id)) s.countUsage(params.config, input, length, Date.now() - started)
    }
  }
}

async function draft(w: Worker, j: Job, card: GoalCard, signal: AbortSignal) {
  const s = w.store
  let proposal, detail: string | undefined
  try {
    const raw = await collect(
      jobStream(w, j, card, signal),
      {
        config: j.model,
        system: j.directGoal ? chatPlanGuide : planGuide,
        signal,
        thinking: false,
        responseFormat: 'json',
        jsonSchema: j.directGoal ? chatPlanFormat : planFormat,
        maxTokens: 1000,
        messages: [
          {
            role: 'user',
            content:
              j.compose.text +
              (card.instructions?.length ? '\n' + card.instructions.join('\n') : '') +
              (j.compose.attachments?.length
                ? '\nThe user selected ' + j.compose.attachments.length + ' files for use after plan confirmation.'
                : ''),
          },
        ],
      },
      15000,
    )
    proposal = preparePlan(j.compose.text, raw, j.directGoal)
  } catch (e) {
    signal.throwIfAborted()
    proposal = preparePlan(j.compose.text)
    detail = 'I used a local outline because the model could not plan this request. ' + short(info(e), 220)
  }
  s.atomic(() => {
    const current = ensureCurrent(s, j, card.revision, signal)
    const input = j.input && s.get('messages', j.input)
    const startLocal =
      proposal.automatic &&
      current.j.directGoal &&
      card.revision === 1 &&
      !isRemote(j.model) &&
      sameModel(j.model, s.settings.model) &&
      sameModel(card.model, j.model) &&
      !card.reviewer &&
      !card.notes?.length &&
      !card.instructions?.length &&
      !j.research &&
      !j.goalRecords &&
      !j.compose.attachments?.length &&
      activeChannel(s, j.compose.channel) &&
      current.task.status === 'queued' &&
      input &&
      input.role === 'user' &&
      input.task === j.task &&
      !input.edited &&
      !input.internal &&
      input.channel === j.compose.channel &&
      input.text === j.compose.text
    const goal: GoalCard = {
      ...card,
      title: proposal.title,
      steps: proposal.steps,
      revision: card.revision + 1,
      phase: 'ready',
      detail: detail || (j.directGoal && !startLocal ? 'Check these steps before I continue.' : undefined),
      estimatedCalls: goalCount(proposal.steps),
    }
    if (startLocal) {
      goal.phase = 'running'
      goal.expiresAt = Date.now() + goalLifetime
      s.patch('tasks', current.task.id, { title: proposal.title })
      queue(s, j, goal, 'Starting the requested local work', { directGoal: undefined })
      return
    }
    s.patch('jobs', j.id, { state: 'finished', directGoal: undefined })
    s.patch('messages', j.output, { goal, status: 'done', text: '', activity: undefined })
    s.step(j.task, 'Your plan is ready to edit.', { title: proposal.title, status: 'input' })
  })
}

function finish(w: Worker, j: Job, card: GoalCard, m: Message) {
  const s = w.store
  let drafts = 0,
    files = 0
  for (const step of card.steps) {
    if (step.artifact) files++
    if (step.kind !== 'email' || !step.result) continue
    let headers: { to: string[]; cc?: string[] } = { to: [] }
    try {
      headers = emailRecipients(j.compose.text)
    } catch {
      /* unsupported address formats remain blank */
    }
    const a = prepare(s, w.kit, j.compose.channel, j.task, {
      type: 'draft_email',
      ...headers,
      subject: step.note || card.title,
      body: step.result,
    })
    step.approval = a.id
    // The draft now has a single source of truth in the separate review.
    step.result = undefined
    s.addMessage({
      channel: j.compose.channel,
      task: j.task,
      role: 'assistant',
      approval: a.id,
      text: 'Your email draft is ready to review. Nothing has been sent.',
    })
    drafts++
  }
  const labels = [
    files && files + (files === 1 ? ' file' : ' files'),
    drafts && drafts + (drafts === 1 ? ' unsent draft' : ' unsent drafts'),
  ].filter(Boolean)
  const warnings = card.steps.some((step) => step.warnings?.length)
  const summary =
    (labels.length ? labels.join(' and ') + (files + drafts === 1 ? ' is' : ' are') : 'Your analysis is') +
    ' ready for review.' +
    (warnings ? ' Check the flagged details.' : '')
  const final: GoalCard = {
    ...card,
    phase: 'complete',
    expiresAt: undefined,
    completedAt: Date.now(),
    detail: summary,
  }
  s.patch('jobs', j.id, { state: 'finished', research: undefined, goalRecords: undefined })
  s.patch('messages', m.id, { goal: final, status: 'done', text: '', activity: undefined })
  s.step(j.task, summary, { status: s.reviewStatus(j.task) || 'review' })
}

/** One step per turn of the existing worker queue. The output and checkpoint
 * commit in one transaction. Stop, deletion and a late provider response cannot
 * create duplicate files or execute a prior action again. */
export async function runGoal(w: Worker, j: Job, signal: AbortSignal) {
  const s = w.store
  try {
    const current = loadGoal(s, j.output)
    const card = current.card
    if (current.j.id !== j.id || current.j.state !== 'running') return
    if (card.phase === 'planning') return await draft(w, j, card, signal)
    if (card.phase !== 'running') throw new AppError('Review the goal before starting work.')
    if (card.expiresAt && card.expiresAt <= Date.now()) {
      s.atomic(() => cancelGoal(s, current.j, 'The run window ended. Start a new goal.'))
      return
    }
    assertConnections(w, card)
    const index = card.steps.findIndex((step) => step.status !== 'done')
    const step = card.steps[index]
    if (!step || step.kind === 'web') throw new AppError('Review the missing source selection.')
    const update = (activity: string) => {
      ensureCurrent(s, j, card.revision, signal)
      s.patch('messages', j.output, { status: 'writing', activity, goal: card })
    }
    const label = stepTitle[step.kind]
    card.revision++
    step.status = 'working'
    step.startedAt = Date.now()
    step.attempts++
    s.atomic(() => {
      s.patch('messages', j.output, { status: 'writing', goal: card, activity: label })
      s.step(j.task, label, { status: 'working' })
    })
    const stream = jobStream(w, j, card, signal)
    let generated: Generated
    let records: Job['goalRecords']
    if (step.kind === 'sources') {
      const source = await gather(w, j, card, step, signal)
      records = source.items
      generated = {
        note: 'Found ' + records.length + (records.length === 1 ? ' relevant record' : ' relevant records'),
        warnings: source.warnings,
      }
    } else if (step.kind === 'check') {
      generated = await inspectResults(s, j, card, step, signal, stream, update)
    } else {
      generated = await produce(s, j, card, step, signal, stream, update)
    }
    signal.throwIfAborted()
    assertConnections(w, card)
    s.atomic(() => {
      const { m } = ensureCurrent(s, j, card.revision, signal)
      const done: GoalStep = {
        ...step,
        status: 'done',
        completedAt: Date.now(),
        note: generated.note,
        result: generated.result,
        warnings: generated.warnings?.length ? generated.warnings : undefined,
      }
      if (records) s.patch('messages', j.output, { sources: records.map(citation) })
      if (generated.correction) {
        const { index, candidate } = generated.correction
        const revised = card.steps[index]
        if (candidate.file && revised.artifact) {
          const file = s.need('artifacts', revised.artifact)
          if (file.version !== revised.version || file.kind !== candidate.file.kind)
            throw new AppError('File changed during review. Check the current file and try again.')
          const corrected = writeArtifact(
            s,
            { ...file, title: candidate.file.title },
            attributeDocument(candidate.file.body, file.kind, m.webSources),
            'opendawn',
          )
          revised.version = corrected.version
        } else if (revised.artifact || !candidate.result)
          throw new AppError('The revision has the wrong format. Review the original.')
        revised.revised = true
        revised.result = candidate.result
        revised.note = candidate.note
        revised.completedAt = Date.now()
      }
      if (generated.file) {
        const { title, kind, body } = generated.file
        const file = writeArtifact(
          s,
          { title, kind, channel: j.compose.channel, task: j.task },
          attributeDocument(body, kind, m.webSources),
          'opendawn',
          generated.file.literal ? 'literal' : 'generated',
        )
        done.artifact = file.id
        done.version = file.version
        s.patch('artifacts', file.id, {
          webSources: m.webSources,
          sources: m.sources,
          chart: generated.file.chart,
          webReview: done.warnings?.length
            ? { version: file.version, note: short(done.warnings.join(' '), 700) }
            : undefined,
        })
        if (j.task) s.patch('tasks', j.task, { artifact: file.id })
      }
      card.steps[index] = done
      card.revision++
      const following = card.steps[index + 1]
      if (following) {
        queue(
          s,
          j,
          card,
          label + ' finished. Next up, ' + stepTitle[following.kind].toLowerCase() + '.',
          records ? { goalRecords: records } : {},
        )
      } else {
        finish(w, j, card, m)
      }
    })
  } catch (error) {
    if (signal.aborted || s.get('jobs', j.id)?.state !== 'running') return
    const goal = s.get('messages', j.output)?.goal
    if (goal?.expiresAt && goal.expiresAt <= Date.now()) {
      s.atomic(() => cancelGoal(s, j, 'The 24-hour run window ended. Start a new goal to share fresh sources.'))
      return
    }
    blockGoal(s, j, info(error))
  }
}
