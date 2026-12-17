import { createHash } from 'node:crypto'
import type { Approval, Citation, Message } from '../../shared/app.ts'
import type { Connector, SourceKind } from '../../shared/connectors.ts'
import { sameModel } from '../../shared/goals.ts'
import type { ToolLinks } from '../../shared/tools.ts'
import type { Connectors } from '../connectors/index.ts'
import { directMessage, plainChat } from '../memory/scope.ts'
import { entity, type Job, type Store } from '../store.ts'

export const limits = { targets: 4, calls: 8, reviews: 3, repairs: 3, perSearch: 5, sources: 15, linked: 8 }
export type ToolReply = Partial<Message> & ToolLinks
export type TurnContext = { store: Store; input: string }

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url')
}

/** Server-private. The model never selects an account or supplies an item id. */
export type Target = { id: string; source: SourceKind; label: string; stamp: string }
export function bind(c: Connector, source: SourceKind, label: string): Target {
  return { id: c.id, source, label, stamp: digest(c) }
}

export function available(c: Connector, source: SourceKind) {
  if (!c.sources.includes(source)) return false
  if (c.kind === 'mcp') return source === 'tool' && c.actions.includes('call_tool') && !!c.tools?.length
  if (source === 'tool') return false
  if (c.kind === 'apple')
    return (
      c.appleStatus === 'connected' &&
      ((source === 'event' && c.apple === 'calendar') || (source === 'reminder' && c.apple === 'reminders'))
    )
  if (c.kind === 'google')
    return !!c.google?.services.includes(source === 'mail' ? 'gmail' : source === 'event' ? 'calendar' : 'drive')
  return true
}

type SourceLink = { message: string; numbers: number[]; stamp: string; grants: Target[]; reviews?: string[] }
type Review = { id: string; signature: string; target: Target }
type Receipt = Review & { result: string; previousRef?: string }
export type Step = {
  key: string
  name: string
  operation: 'search' | 'detail' | 'review'
  target?: number
  query?: string
  numbers?: number[]
  failed?: boolean
  truncated?: boolean
}
export interface Run {
  steps: Step[]
  receipts: Receipt[]
  sources?: SourceLink
  previousNumbers?: number[]
  structured?: boolean
  repairs?: number
}

export interface ToolScope {
  kind: 'tools'
  ids: string[]
  missing?: never
  targets: Target[]
  followup?:
    { kind: 'detail'; source?: SourceKind; each: boolean; linked: boolean } | { kind: 'review' | 'search' }
  problem?: Pick<Message, 'text' | 'link'>
  run?: Run
  pending?: Review & { consumed?: boolean }
  summaryOnly?: boolean
}

/** Track what the user asked to read independently of model prose. A
 * failed attempt counts as checked but is still reported as unavailable. */
export function remaining(scope: ToolScope, run: Run, items: Citation[]) {
  const unchecked = scope.targets.filter((_, i) => !run.steps.some((s) => s.target === i))
  const opened = new Set(run.steps.flatMap((s) => (s.operation === 'detail' ? s.numbers || [] : [])))
  const followup = scope.followup
  const numbers = items.map((_, i) => i + 1)
  let unread = numbers.filter((n) => !opened.has(n))
  let next: Step['operation'] | undefined
  if (followup?.kind === 'detail') {
    const applicable = numbers.filter(
      (n) =>
        (!followup.source || items[n - 1].kind === followup.source) &&
        (!followup.linked || run.previousNumbers?.[n - 1]),
    )
    const pending = applicable.filter((n) => !opened.has(n))
    if (pending.length && (followup.each || pending.length === applicable.length)) {
      next = 'detail'
      unread = pending
    }
  } else if (followup && run.steps.filter((s) => s.operation === followup.kind).length === 1) {
    next = followup.kind
  }
  return { unchecked, unread, next }
}

export function eligibleTurn(j: Job) {
  return !!(
    j.allowChatTools &&
    j.mode === 'answer' &&
    !j.watchRequest &&
    !j.task &&
    !j.phone &&
    !j.routine &&
    !j.scheduled &&
    !j.scheduledBy &&
    !j.research &&
    !j.extraContext &&
    !j.threadOnly &&
    !j.goalThread &&
    !j.reference &&
    !j.approvedUrl &&
    !j.handoffGuard
  )
}

export function currentTurn(s: Store, j: Job) {
  const input = j.input && s.get('messages', j.input)
  return !!(
    eligibleTurn(j) &&
    plainChat(s, j.compose) &&
    sameModel(j.model, s.settings.model) &&
    input &&
    directMessage(input, j.compose.channel) &&
    !input.memoryControl &&
    input.text === j.compose.text
  )
}

function sourceLink(message: string, numbers: number[], items: Citation[], list: Connector[]): SourceLink {
  const grants: Target[] = []
  for (const item of items) {
    const c = list.find((c) => c.id === item.connectorId)
    if (!c || item.kind === 'tool' || !available(c, item.kind)) throw new ChangedAccess()
    if (!grants.some((g) => g.id === c.id && g.source === item.kind)) grants.push(bind(c, item.kind, c.kind))
  }
  return { message, numbers, stamp: digest(items), grants }
}

/** Only the immediately preceding, visible answer in this conversation
 * can supply references. A link authorizes details, never a fresh search. */
export function linkedRun({ store: s, input }: TurnContext, text: string, list: Connector[]): Run | undefined {
  const user = s.get('messages', input)
  if (!user || user.role !== 'user' || user.internal) return
  const row = s.db
    .prepare(
      "SELECT value FROM items WHERE kind='messages' AND rowid < (SELECT rowid FROM items WHERE kind='messages' AND id=?) " +
        "AND json_extract(value,'$.channel')=? AND NOT coalesce(json_extract(value,'$.internal'),0) ORDER BY rowid DESC LIMIT 1",
    )
    .get(input, user.channel)
  if (!row) return
  const m = JSON.parse(String(row.value)) as Message & ToolLinks
  if (
    m.role !== 'assistant' ||
    m.status !== 'done' ||
    m.edited ||
    m.task ||
    m.approval ||
    m.routine ||
    m.goal ||
    m.link ||
    m.command ||
    m.memoryControl ||
    m.artifact ||
    m.past ||
    m.browser ||
    m.brief
  )
    return
  const parent = s.jobForMessage(m.id)
  if (!parent || parent.state !== 'finished' || !currentTurn(s, parent)) return
  const scope = parent.pluginScope
  const prior = scope?.kind === 'tools' ? scope.run?.receipts || [] : []
  const receipts = prior.filter((r) => m.toolResults?.includes(r.id))
  const items = m.sources || []
  if (!items.length && !receipts.length) return
  const ordinals = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth']
  const ordinal =
    /\b(?:the )?(first|second|third|fourth|fifth|sixth|seventh|eighth) (?:one|item|source|message|result|issue)\b/i.exec(
      text,
    )
  const explicit = [...text.matchAll(/\[(M?\d{1,3})\]|\b(?:source|result|item) #?(M?\d{1,3})\b/gi)].map((v) =>
    (v[1] || v[2]).toUpperCase(),
  )
  if (ordinal) explicit.push((items.length ? '' : 'M') + (ordinals.indexOf(ordinal[1].toLowerCase()) + 1))
  const numbers = explicit.length
    ? [...new Set(explicit.filter((v) => !v.startsWith('M')).map(Number))]
    : items.slice(0, limits.linked).map((_, i) => i + 1)
  const selected = explicit.length
    ? receipts.filter((_, i) => explicit.includes('M' + (i + 1)))
    : receipts.slice(-limits.reviews)
  if (
    numbers.length > limits.linked ||
    selected.length > limits.reviews ||
    numbers.some((n) => !items[n - 1]) ||
    explicit.some((v) => v.startsWith('M') && !receipts[Number(v.slice(1)) - 1])
  )
    throw new ChangedAccess()
  const sources = sourceLink(
    m.id,
    numbers,
    numbers.map((n) => items[n - 1]),
    list,
  )
  if (scope?.kind === 'tools') {
    const previous = [...scope.targets, ...(scope.run?.sources?.grants || [])]
    if (sources.grants.some((g) => !previous.some((v) => v.id === g.id && v.stamp === g.stamp)))
      throw new ChangedAccess()
  }
  sources.reviews = selected.map((r) => r.id)
  return {
    steps: [],
    receipts: selected.map((r) => ({ ...r, previousRef: 'M' + (receipts.indexOf(r) + 1) })),
    sources,
    previousNumbers: numbers,
  }
}

export class ChangedAccess extends Error {}

function approved(s: Store, channel: string, review: Review) {
  const a = s.get('approvals', review.id)
  if (
    !a ||
    a.state !== 'approved' ||
    !a.result ||
    a.channel !== channel ||
    a.task ||
    a.action.type !== 'call_tool' ||
    a.action.connectorId !== review.target.id
  )
    throw new ChangedAccess()
  const signed = s.proposal(a.id)
  if (
    signed.signature !== review.signature ||
    digest(signed.action) !== digest(a.action) ||
    signed.title !== a.title ||
    signed.preview !== a.preview
  )
    throw new ChangedAccess()
  return { result: a.result, tool: a.action.tool }
}

/** Recheck after each await as well as before supplying any data to a model. */
export function checkRun(s: Store, kit: Connectors, j: Job, scope: ToolScope, run: Run) {
  const list = kit.list()
  if (!currentTurn(s, j)) throw new ChangedAccess()
  const grants = [...scope.targets, ...(run.sources?.grants || []), ...run.receipts.map((r) => r.target)]
  for (const g of grants) {
    const c = list.find((c) => c.id === g.id)
    if (!c || !available(c, g.source) || digest(c) !== g.stamp) throw new ChangedAccess()
  }
  const channel = j.compose.channel
  let items: Citation[] = []
  if (run.sources) {
    const m = s.get('messages', run.sources.message) as (Message & ToolLinks) | undefined
    if (
      !m ||
      m.channel !== channel ||
      m.internal ||
      m.status !== 'done' ||
      m.role !== 'assistant' ||
      m.edited ||
      m.task ||
      (run.sources.numbers.length && !m.sources) ||
      run.sources.reviews?.some((id) => !m.toolResults?.includes(id))
    )
      throw new ChangedAccess()
    items = run.sources.numbers.map((n) => m.sources![n - 1])
    if (digest(items) !== run.sources.stamp) throw new ChangedAccess()
  }
  const receipts = run.receipts.map((r, i) => {
    const { result, tool } = approved(s, channel, r)
    if (digest(result) !== r.result) throw new ChangedAccess()
    const output = result.output || ''
    const cap = Math.min(4000, Math.floor(12000 / run.receipts.length))
    return {
      ref: 'M' + (i + 1),
      previousRef: r.previousRef,
      service: r.target.label,
      tool,
      text: output.slice(0, cap),
      truncated: output.length > cap,
    }
  })
  return { list, items, receipts }
}

/** Save only signed references and a bounded call log. Evidence stays on
 * existing citation and review cards. No second database of tool output. */
export function pauseForReview(
  s: Store,
  kit: Connectors,
  j: Job,
  scope: ToolScope,
  run: Run,
  target: Target,
  review: Approval,
  items: Citation[],
) {
  const pending = { id: review.id, signature: s.proposal(review.id).signature, target }
  const sources = items.length
    ? sourceLink(
        j.output,
        items.map((_, i) => i + 1),
        items,
        kit.list(),
      )
    : undefined
  // A refined search may contain text from an earlier result. Keep only
  // its digest when waiting for review, not a duplicate of that text.
  const steps = run.steps.map(({ query: _query, ...step }) => step)
  s.patch('jobs', j.id, { pluginScope: { ...scope, pending, run: { ...run, steps, sources } } })
  s.patch('messages', j.output, { approval: review.id, sources: items.length ? items : undefined })
}

/** Call after the normal signed approval completes, before the generic
 * summary. True means this receipt belongs to a chat turn and was handled.
 * A manual edit, changed grant or model switch stops the original chain. */
export function resumeToolTurn(s: Store, kit: Connectors, approval: Approval): boolean {
  if (approval.action.type !== 'call_tool' || approval.state !== 'approved' || approval.task) return false
  const row = s.db
    .prepare(
      "SELECT value FROM items WHERE kind='jobs' AND json_extract(value,'$.pluginScope.pending.id')=? LIMIT 1",
    )
    .get(approval.id)
  if (!row) return false
  const original = JSON.parse(String(row.value)) as Job
  const scope = original.pluginScope
  if (scope?.kind !== 'tools' || !scope.pending || !scope.run) return false
  const { pending, run } = scope
  if (pending.consumed) return true
  const channel = original.compose.channel
  return s.atomic(() => {
    s.patch('jobs', original.id, { pluginScope: { ...scope, pending: { ...pending, consumed: true } } })
    try {
      const m = s.get('messages', original.output)
      if (
        original.state !== 'finished' ||
        !m ||
        m.approval !== pending.id ||
        m.status !== 'done' ||
        m.channel !== channel ||
        m.internal ||
        m.edited ||
        run.steps.length > limits.calls
      )
        throw new ChangedAccess()
      const { result } = approved(s, channel, pending)
      run.receipts.push({ ...pending, result: digest(result) })
      checkRun(s, kit, original, scope, run)
    } catch (e) {
      if (!(e instanceof ChangedAccess)) throw e
      s.addMessage({
        channel,
        role: 'assistant',
        text: 'The approved tool completed. The request, model or connection changed, so I stopped here. Ask again to continue.',
      })
      return true
    }
    const model = original.model
    const output = s.addMessage({
      channel,
      model,
      role: 'assistant',
      text: '',
      status: 'queued',
      activity: 'Reading the approved result',
    })
    s.put('jobs', {
      ...entity(),
      input: original.input,
      output: output.id,
      compose: { channel, text: original.compose.text },
      mode: 'answer',
      model,
      allowChatTools: true,
      state: 'queued',
      pluginScope: { ...scope, pending: undefined, run },
    })
    return true
  })
}
