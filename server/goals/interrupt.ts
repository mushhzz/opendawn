import type { Job, Store } from '../store.ts'
import type { GoalCard } from '../../shared/goals.ts'

/** Keep the same output id throughout the run. Only an unfinished step can
 * be replayed. Completed artifacts and approval ids are durable checkpoints. */
export function interruptGoal(store: Store, j: Job, reason: string, requeue = false) {
  const message = store.get('messages', j.output)
  const card = message?.goal
  if (!card || !message) return false
  if (card.phase !== 'planning' && card.phase !== 'running') return false
  const next: GoalCard = {
    ...card,
    revision: card.revision + 1,
    phase: requeue ? card.phase : 'paused',
    detail: reason,
    steps: card.steps.map((step) =>
      step.status === 'working' ? { ...step, status: 'pending', note: undefined, startedAt: undefined } : step,
    ),
  }
  store.patch('jobs', j.id, { state: requeue ? 'queued' : 'stopped' })
  store.patch('messages', j.output, {
    goal: next,
    text: '',
    status: requeue ? 'queued' : 'done',
    activity: requeue ? reason : undefined,
  })
  store.step(j.task, reason, { status: requeue ? 'queued' : 'stopped' })
  return true
}
