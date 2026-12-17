import { createHash } from 'node:crypto'
import type { Message } from '../../shared/app.ts'
import type { Job, Store } from '../store.ts'
import { directMessage } from './scope.ts'
import { recallPlan, type Recall } from './work-recall.ts'
import { roleEvidence } from './work-roles.ts'
import { availableFacts } from './work-store.ts'
import { workAccess } from './work-access.ts'

type LastAnswer = { input: string; output?: string; job?: string; ticket: string }
const lastAnswers = new WeakMap<Store, Map<string, LastAnswer[]>>()
const maxFollowUps = 4

/** Keep only IDs and fingerprints. Starting a new subject replaces the
 * chain. Never drop its anchor to extend a pronoun beyond the limit. */
function setLast(s: Store, channel: string, answer: LastAnswer, prior?: string) {
  const byChannel = lastAnswers.get(s) || new Map<string, LastAnswer[]>()
  const chain = prior ? (byChannel.get(channel) ?? []) : []
  if (prior && (chain.at(-1)?.input !== prior || chain.length >= maxFollowUps)) byChannel.delete(channel)
  else byChannel.set(channel, [...chain, answer])
  lastAnswers.set(s, byChannel)
}

export function rememberAnswer(s: Store, j: Job, ticket: string, prior?: string) {
  if (j.input) setLast(s, j.compose.channel, { input: j.input, output: j.output, job: j.id, ticket }, prior)
}

function statementPlan(s: Store, channel: string, input: string): Recall | undefined {
  const entry = availableFacts(s, channel).find((i) => i.origin === 'instruction' && i.source?.id === input)
  if (!entry) return
  const claim = roleEvidence(entry)
  if (claim) return { items: [entry], focus: { person: claim.person, target: claim.target } }
  if (entry.kind === 'person') return { items: [entry], focus: { person: entry.name } }
  if (entry.kind === 'project' || entry.kind === 'client')
    return { items: [entry], focus: { target: { kind: entry.kind, name: entry.name } } }
}

export function rememberStatement(s: Store, input: Message) {
  const { requestKey, available, options } = workAccess(s)
  if (!available || !options.recall) return
  const plan = statementPlan(s, input.channel, input.id)
  if (plan) setLast(s, input.channel, { input: input.id, ticket: fingerprint(requestKey, plan) })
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
  const chain = lastAnswers.get(s)?.get(channel)
  if (!chain) return
  // Check relative to this input, even if another job has since been queued.
  const messages = s.db
    .prepare(
      "SELECT id FROM items WHERE kind='messages' AND json_extract(value,'$.channel')=? " +
        "AND rowid < (SELECT rowid FROM items WHERE kind='messages' AND id=?) " +
        "AND NOT coalesce(json_extract(value,'$.internal'),0) ORDER BY rowid DESC LIMIT ?",
    )
    .all(channel, id, 2 * chain.length)
    .reverse()
  let prior: { focus: NonNullable<Recall['focus']>; id: string } | undefined
  for (const [n, last] of chain.entries()) {
    const question = messages[2 * n]
    const reply = messages[2 * n + 1]
    if (!reply || (last.output && reply.id !== last.output) || question?.id !== last.input) return
    const previous = s.get('messages', last.input)
    const receipt = s.get('messages', String(reply.id))
    if (
      !previous?.memoryControl ||
      !directMessage(previous, channel) ||
      !receipt?.memoryControl ||
      receipt.status !== 'done' ||
      receipt.role !== 'assistant' ||
      receipt.link?.type !== 'memory' ||
      receipt.edited ||
      Date.now() - receipt.createdAt > 10 * 60_000
    )
      return
    if (last.output) {
      const job = last.job && s.get('jobs', last.job)
      if (
        !job ||
        job.state !== 'finished' ||
        job.output !== last.output ||
        job.input !== last.input ||
        job.compose.channel !== channel ||
        job.compose.text !== previous.text
      )
        return
    }
    // Rebuild the subject from saved evidence, never from a model's reply.
    const plan: Recall | undefined = last.output
      ? recallPlan(s, channel, previous.text, prior?.focus)
      : statementPlan(s, channel, last.input)
    if (!plan?.focus || fingerprint(token, plan, prior?.id) !== last.ticket) return
    prior = { focus: plan.focus, id: last.input }
  }
  return prior
}
