import { createHash } from 'node:crypto'
import type { Router } from 'express'
import { z } from 'zod'
import { fillWorkflow, workflowLimits, workflowRunProblem } from '../../shared/workflows.ts'
import { goalCount } from '../../shared/goals.ts'
import { confirmSteps } from '../goals/plan.ts'
import { loadGoal } from '../goals/state.ts'
import { enqueue } from '../intent.ts'
import { id } from '../schema.ts'
import { AppError, type Store } from '../store.ts'
import {
  createWorkflowStorage,
  deleteWorkflow,
  listWorkflows,
  needWorkflow,
  revision,
  saveWorkflow,
} from './store.ts'

const run = z.strictObject({
  channel: id,
  revision,
  values: z.array(z.string().max(workflowLimits.value)).max(workflowLimits.inputs),
  context: z.string().max(workflowLimits.instruction).default(''),
  idempotencyKey: z.uuid(),
})

/** A saved plan replaces only the planning call. The transaction publishes a
 * ready goal, with no runnable job until the ordinary /goals start review. */
export function prepareWorkflow(s: Store, workflowId: string, raw: unknown) {
  const { channel, revision, values, context, idempotencyKey } = run.parse(raw)
  return s.atomic(() => {
    const workflow = needWorkflow(s, channel, workflowId, revision)
    const issue = workflowRunProblem(workflow, values, context)
    if (issue) throw new AppError(issue)
    const steps = confirmSteps(fillWorkflow(workflow.steps, values))
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([workflowId, channel, revision, values, context]))
      .digest('hex')
    const prior = s.db.prepare('SELECT fingerprint,goal FROM workflow_runs WHERE request=?').get(idempotencyKey)
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw new AppError('Review this run again with the current inputs.', 409)
      const { m } = loadGoal(s, String(prior.goal))
      if (m.channel !== channel) throw new AppError('This goal is no longer available here.', 409)
      return m
    }
    const text = 'Run the “' + workflow.name + '” workflow.' + (context.trim() ? '\n' + context.trim() : '')
    const output = enqueue(s, { channel, text, intent: 'goal' })
    const { j, card, task } = loadGoal(s, output.id)
    // Keep the replay command and its one-off context out of conversational recall.
    if (j.input) s.patch('messages', j.input, { command: true })
    s.patch('jobs', j.id, { state: 'finished' })
    const ready = s.patch('messages', output.id, {
      status: 'done',
      activity: undefined,
      goal: {
        ...card,
        title: workflow.name,
        phase: 'ready',
        revision: card.revision + 1,
        estimatedCalls: goalCount(steps),
        steps,
      },
    })
    s.step(task.id, 'Your workflow is ready to review.', { title: workflow.name, status: 'input' })
    s.db
      .prepare('INSERT INTO workflow_runs (request,workflow,fingerprint,goal) VALUES (?,?,?,?)')
      .run(idempotencyKey, workflowId, fingerprint, ready.id)
    return ready
  })
}

export function registerWorkflows(api: Router, s: Store) {
  createWorkflowStorage(s)
  api.use('/workflows', (req, _res, next) => {
    if (
      req.get('x-opendawn') !== '1' ||
      req.get('x-opendawn-workspace') !== s.workspaceId ||
      (req.method !== 'GET' && (req.get('origin') !== 'http://' + req.get('host') || !req.is('application/json')))
    )
      throw new AppError('Open Workflows in this workspace.', 403)
    next()
  })
  api.get('/workflows', (req, res) => {
    const { channel } = z.strictObject({ channel: id }).parse(req.query)
    res.json(listWorkflows(s, channel))
  })
  api.post('/workflows', (req, res) => {
    res.json(saveWorkflow(s, req.body))
  })
  api.put('/workflows/:id', (req, res) => {
    res.json(saveWorkflow(s, req.body, req.params.id))
  })
  api.delete('/workflows/:id', (req, res) => {
    deleteWorkflow(s, req.params.id, req.body)
    res.status(204).end()
  })
  api.post('/workflows/:id/run', (req, res) => {
    res.json(prepareWorkflow(s, req.params.id, req.body))
  })
}
