import { z } from 'zod'
import type { Citation } from '../../shared/app.ts'
import type { Connector, SearchOptions, SourceItem } from '../../shared/connectors.ts'
import { lookupWindow } from '../calendar-query.ts'
import { clip } from '../connectors/common.ts'
import { ConnectorError, type Connectors } from '../connectors/index.ts'
import { citation } from '../context.ts'
import { prepare } from '../reviews.ts'
import type { Job, Store } from '../store.ts'
import type { Stream } from '../worker.ts'
import { observeWatches } from '../watches/engine.ts'
import { fold, grounded, reviewKey } from './arguments.ts'
import { choose, offers, summarize } from './model.ts'
import {
  ChangedAccess,
  checkRun,
  digest,
  limits,
  pauseForReview,
  type Run,
  type Step,
  type Target,
  type ToolReply,
  type ToolScope,
} from './state.ts'

const search = z
  .object({
    query: z
      .string()
      .trim()
      .max(96)
      .regex(/^[\p{L}\p{N}\p{M} ._#'’-]*$/u)
      .default(''),
  })
  .strict()
const detail = z.object({ number: z.number().int().min(1).max(limits.sources) }).strict()

function validRow(item: SourceItem, target: Pick<Target, 'id' | 'source'>) {
  return (
    !!item.id &&
    item.id.length <= 16_384 &&
    item.connectorId === target.id &&
    item.kind === target.source &&
    item.kind !== 'tool'
  )
}

function options(j: Job, s: Store, c: Connector, target: Target, signal: AbortSignal): SearchOptions {
  const text = j.compose.text
  const timeZone = s.settings.timezone
  // A review may be approved tomorrow. Resolve "today" against the
  // original user request, not the newly queued continuation.
  const requested = j.input ? s.need('messages', j.input).createdAt : j.createdAt
  const bounded =
    target.source === 'event' ||
    /\b(?:today|tomorrow|yesterday|last week|this week|next week|(?:past|next) (?:7|seven) days|past week|\d{4}-\d{2}-\d{2}|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i.test(
      text,
    )
  return {
    connectorId: target.id,
    provider: c.kind,
    kind: target.source,
    signal,
    timeZone,
    limit: limits.perSearch,
    ...(bounded && lookupWindow(text, timeZone, requested)),
  }
}

function links(run: Run, items: Citation[]): ToolReply {
  return {
    ...(items.length && { sources: items.map(citation) }),
    ...(run.receipts.length && { toolResults: run.receipts.map((r) => r.id) }),
  }
}

function changed(): ToolReply {
  return {
    text: 'The request, model, result or connection changed while I was working. Please check access and ask again.',
    link: { type: 'plugins' },
  }
}

function coverage(scope: ToolScope, run: Run, stopped: boolean, clipped: boolean) {
  const unchecked = scope.targets.filter((_, i) => !run.steps.some((s) => s.target === i))
  const failed = scope.targets.filter((_, i) => run.steps.some((s) => s.target === i && s.failed))
  const labels = (targets: Target[]) => targets.map((t) => t.label).join(', ')
  const gaps: string[] = []
  if (unchecked.length) gaps.push('I didn’t check ' + labels(unchecked) + '.')
  if (failed.length) gaps.push('Some records from ' + labels(failed) + ' were unavailable.')
  if (run.steps.some((s) => s.operation === 'detail' && s.failed))
    gaps.push('Some source details were unavailable.')
  if (stopped) gaps.push('I stopped before a repeated or unsupported lookup.')
  else if (run.steps.length >= limits.calls) gaps.push('I reached the lookup limit for this request.')
  if (clipped || run.steps.some((s) => s.truncated)) gaps.push('Only a selection of matching results was used.')
  return gaps.join(' ') || undefined
}

/** One model decision per lookup. The ledger survives a review pause so
 * approving a call cannot reset the budget or replay an earlier action. */
export async function toolTurn(
  s: Store,
  kit: Connectors,
  j: Job,
  scope: ToolScope,
  stream: Stream,
  signal: AbortSignal,
): Promise<ToolReply> {
  signal.throwIfAborted()
  if (scope.problem) return scope.problem
  if (scope.pending) {
    // Local job recovery may replay a job after the review was saved, but
    // before the worker marked its reply done. Never create a second card.
    const a = s.get('approvals', scope.pending.id)
    if (a?.state !== 'pending' || a.channel !== j.compose.channel) return changed()
    return { approval: a.id, text: 'Review the tool and its arguments before I run it.' }
  }
  const run: Run = scope.run ? structuredClone(scope.run) : { steps: [], receipts: [] }
  const activity = (label: string) => {
    if (s.get('messages', j.output)?.status === 'writing') s.patch('messages', j.output, { activity: label })
  }
  const check = () => {
    signal.throwIfAborted()
    return checkRun(s, kit, j, scope, run)
  }
  const turn = { store: s, job: j, stream, signal }
  try {
    const { items: initial, list, receipts } = check()
    const items: SourceItem[] = [...initial]
    const text = j.compose.text
    let stopped = false
    let retryUnchecked = false
    function unvisited(target: Target) {
      return !run.steps.some((step) => step.target === scope.targets.indexOf(target))
    }
    // A duplicate is never dispatched. If an explicitly requested service
    // remains unchecked, give the planner one narrower choice before stopping.
    function refocus() {
      if (run.retriedCoverage || !scope.targets.some(unvisited)) return false
      run.retriedCoverage = true
      retryUnchecked = true
      return true
    }
    const seen = (step: Step) => {
      if (run.steps.some((v) => v.key === step.key)) return true
      run.steps.push(step)
      return false
    }
    while (!scope.summaryOnly && run.steps.length < limits.calls) {
      check()
      let choices = offers(scope, run, list, text, items)
      if (retryUnchecked) {
        retryUnchecked = false
        choices = choices.filter((offer) => 'target' in offer && unvisited(offer.target))
        if (!choices.length) {
          stopped = true
          break
        }
      }
      if (!choices.length) break
      const selected = await choose(turn, choices, run, items, receipts)
      check()
      if (selected === 'structured') {
        run.structured = true
        continue
      }
      if (!selected || selected.offer.kind === 'finish') break
      const { offer, args } = selected
      const name = offer.definition.name
      if (offer.kind === 'review') {
        const { target, tool } = offer
        const key = reviewKey(target.id, tool, args, offer.definition.parameters, text, items, receipts)
        if (!key || seen({ key, name, operation: 'review', target: scope.targets.indexOf(target) })) {
          if ((key || (run.steps.length && unvisited(target))) && refocus()) continue
          stopped = true
          break
        }
        try {
          // Keep a bounded detail excerpt on the review's visible source
          // card so the next decision can use it without a second read.
          const sources = items.map((item) => ({
            ...citation(item),
            snippet: clip(item.body || item.snippet, 1200),
          }))
          const review = s.atomic(() => {
            const a = prepare(s, kit, j.compose.channel, undefined, {
              type: 'call_tool',
              connectorId: target.id,
              tool,
              args,
            })
            pauseForReview(s, kit, j, scope, run, target, a, sources)
            return a
          })
          return {
            ...links(run, items),
            sources: sources.length ? sources : undefined,
            approval: review.id,
            text: 'Review this ' + target.label + ' lookup. I’ll continue with its result if you allow it.',
          }
        } catch (e) {
          if (!(e instanceof ConnectorError)) throw e
          return { ...links(run, items), text: e.message + ' Please check the tool details and ask again.' }
        }
      }
      if (offer.kind === 'detail') {
        const parsed = detail.safeParse(args)
        const index = parsed.success ? parsed.data.number - 1 : -1
        const item = items[index]
        if (!item) {
          stopped = true
          break
        }
        const step: Step = { key: digest(['detail', item.id]), operation: 'detail', name, numbers: [index + 1] }
        if (seen(step)) {
          if (refocus()) continue
          stopped = true
          break
        }
        try {
          activity('Reading source ' + (index + 1))
          const row = await kit.detail(item.id, signal, false, item.kind)
          check()
          if (row.id !== item.id || !validRow(row, { id: item.connectorId, source: item.kind }))
            throw new ChangedAccess()
          items[index] = row
          observeWatches(s, [row])
        } catch (e) {
          check()
          if (e instanceof ChangedAccess) throw e
          step.failed = true
        }
        continue
      }
      const target = offer.target
      const c = list.find((v) => v.id === target.id)!
      const parsed = search.safeParse(args)
      if (!parsed.success || !grounded(parsed.data.query, c, text, items, receipts)) {
        stopped = true
        break
      }
      const { query } = parsed.data
      const step: Step = {
        key: digest(['search', target.id, target.source, fold(query)]),
        operation: 'search',
        target: scope.targets.indexOf(target),
        query,
        name,
        numbers: [],
      }
      if (seen(step)) {
        if (refocus()) continue
        stopped = true
        break
      }
      const opts = options(j, s, c, target, signal)
      try {
        activity('Searching ' + target.label)
        const result = await (query ? kit.search(query, opts) : kit.recent(opts))
        check()
        if (result.items.some((item) => !validRow(item, target))) throw new ChangedAccess()
        observeWatches(s, result.items)
        step.failed = !!result.errors.length
        step.truncated = result.truncated || result.items.length > limits.perSearch
        for (const row of result.items.slice(0, limits.perSearch)) {
          let index = items.findIndex((item) => item.id === row.id)
          if (index >= 0 && !validRow(items[index], target)) throw new ChangedAccess()
          if (index < 0) {
            if (items.length === limits.sources) {
              step.truncated = true
              break
            }
            index = items.push({ ...citation(row), start: row.start, end: row.end, due: row.due }) - 1
          }
          step.numbers!.push(index + 1)
        }
      } catch (e) {
        check()
        if (e instanceof ChangedAccess) throw e
        step.failed = true
      }
    }
    check()
    const sourceWarning = coverage(
      scope,
      run,
      stopped,
      receipts.some((r) => r.truncated),
    )
    if (!items.length && !receipts.length) {
      if (!run.steps.length || stopped)
        return { text: 'I couldn’t identify a safe lookup. Which records or search terms should I use?' }
      if (run.steps.some((step) => step.failed))
        return {
          text: 'I couldn’t read the requested records. Check the connections in Plugins and try again.',
          link: { type: 'plugins' },
          sourceWarning,
        }
      return { text: 'I found no matching records in the sources I checked.', sourceWarning }
    }
    activity('Summarizing the results')
    const answer = await summarize(turn, run, items, receipts, !!sourceWarning)
    check()
    return {
      ...links(run, items),
      text: answer || 'I couldn’t summarize the linked results. You can check them below.',
      sourceWarning,
    }
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof ChangedAccess) return changed()
    throw e
  }
}
