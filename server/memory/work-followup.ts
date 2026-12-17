import { createHash } from 'node:crypto'
import type { Job, Store } from '../store.ts'
import { directMessage } from './scope.ts'
import { recallPlan, type Recall } from './work-recall.ts'

type LastAnswer = { input: string; output: string; ticket: string }
const lastAnswers = new WeakMap<Store, Map<string, LastAnswer>>()

/** Keep only the IDs of the most recent successful private answer and its
 * fingerprint. No historic model text is ever used as relationship evidence. */
export function rememberAnswer(s: Store, j: Job, ticket: string) {
  const byChannel = lastAnswers.get(s) || new Map<string, LastAnswer>()
  byChannel.set(j.compose.channel, { input: j.input!, output: j.output, ticket })
  lastAnswers.set(s, byChannel)
}

export function fingerprint(token: string, plan: Recall, prior?: string) {
  return (
    'work:recall:' +
    createHash('sha256')
      .update(JSON.stringify([token, plan, prior]))
      .digest('hex')
  )
}

export function priorFocus(s: Store, channel: string, id: string, token: string) {
  const last = lastAnswers.get(s)?.get(channel)
  if (!last) return
  // Check relative to this input, even if another job has since been queued.
  const [reply, question] = s.db
    .prepare(
      "SELECT id FROM items WHERE kind='messages' AND json_extract(value,'$.channel')=? " +
        "AND rowid < (SELECT rowid FROM items WHERE kind='messages' AND id=?) " +
        "AND NOT coalesce(json_extract(value,'$.internal'),0) ORDER BY rowid DESC LIMIT 2",
    )
    .all(channel, id)
  if (reply?.id !== last.output || question?.id !== last.input) return
  const previous = s.get('messages', last.input)
  const receipt = s.get('messages', last.output)
  const job = s.jobForMessage(last.output)
  if (
    !previous?.memoryControl ||
    !directMessage(previous, channel) ||
    job?.state !== 'finished' ||
    job.input !== last.input ||
    job.compose.text !== previous.text ||
    !receipt?.memoryControl ||
    receipt.status !== 'done' ||
    receipt.role !== 'assistant' ||
    receipt.link?.type !== 'memory' ||
    receipt.edited ||
    Date.now() - receipt.createdAt > 10 * 60_000
  )
    return
  const plan = recallPlan(s, channel, previous.text)
  if (plan?.focus && fingerprint(token, plan) === last.ticket) return { focus: plan.focus, id: last.input }
}
