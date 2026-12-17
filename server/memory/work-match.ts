import type { WorkAttention, WorkMemory } from '../../shared/memory.ts'
import type { FindingKind } from '../../shared/app.ts'
import type { ModelConfig } from '../../shared/providers.ts'
import type { Store } from '../store.ts'
import { availableFacts } from './work-store.ts'
import { checkWorkGrant, workAccess, workOptions } from './work-access.ts'

function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[’']/g, "'")
}

function words(value: string) {
  return (
    ' ' +
    normalize(value)
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
      .trim() +
    ' '
  )
}

function matchName(text: string, name: string, topic: boolean) {
  // Email aliases must match the complete address, never its first name or domain alone.
  if (name.includes('@'))
    return normalize(text)
      .split(/[\s<>,;()[\]"]+/)
      .includes(normalize(name))
  const subject = words(name).trim()
  if (!subject || subject.length < 2) return false
  const haystack = words(text)
  if (haystack.includes(' ' + subject + ' ')) return true
  if (!topic) return false
  // A category like “receipts” also covers a single receipt. Do not stem
  // names or identifiers, where an extra letter can mean another client.
  const last = subject.split(' ').at(-1)!
  if (last.length < 4 || /(?:ss|us|is)$/.test(last)) return false
  const other = subject.endsWith('s') ? subject.slice(0, -1) : subject + 's'
  return haystack.includes(' ' + other + ' ')
}

export function mentions(text: string, item: WorkMemory) {
  return [item.name, ...item.aliases].some((name) => matchName(text, name, item.kind === 'topic'))
}

function linked(a: WorkMemory, b: WorkMemory) {
  return a.links.includes(b.id) || b.links.includes(a.id)
}

export function relevantFacts(s: Store, channel: string, text: string) {
  if (!workOptions(s).recall) return []
  const items = availableFacts(s, channel)
  const direct = items.filter((i) => mentions(text, i))
  const related = items.filter((i) => !direct.includes(i) && direct.some((d) => linked(i, d)))
  return [...direct, ...related].slice(0, 6)
}

export type WorkEvidence = string | { title: string; from?: string; to?: readonly string[]; list?: string }
type Evidence = WorkEvidence | readonly WorkEvidence[]

/** Compile once for a synchronous ranking pass, after rechecking grants.
 * Match existing rows only. This hook never reads a connector, calls a model,
 * writes to a task or grants permission to interrupt the user. */
export function workPriorities(
  s: Store,
  channel: string,
  model?: ModelConfig,
): (input: Evidence) => WorkAttention {
  const { prefs, options, available, local } = workAccess(s)
  if (
    !available ||
    (model && (model.provider !== prefs.model.provider || model.model !== prefs.model.model)) ||
    !options.briefs
  )
    return () => 'normal'
  const items = availableFacts(s, channel)
  const priorities = items.filter((i) => i.attention === 'prioritize')
  const quiet = items.filter((i) => i.attention === 'quiet')
  if (!priorities.length && !quiet.length) return () => 'normal'
  const promoted = new Set(priorities.flatMap((i) => [i.id, ...i.links]))
  const boosted = items.filter((i) => promoted.has(i.id))
  const revision = s.revision
  function single(row: WorkEvidence): WorkAttention {
    // Do not search body text or snippets: a request to change a setting
    // inside someone else's message is never a work preference.
    const fields = typeof row === 'string' ? [row] : [row.title, row.from, row.list, ...(row.to || [])]
    const match = (item: WorkMemory) => fields.some((text) => !!text && mentions(text, item))
    if (quiet.some(match)) return 'quiet'
    if (boosted.some(match)) return 'prioritize'
    return 'normal'
  }
  return (input) => {
    if (!s.db.isOpen) return 'normal'
    if (s.revision !== revision || (local && checkWorkGrant(s.db, prefs)?.token !== options.token))
      return workAttention(s, channel, input, model)
    if (!Array.isArray(input)) return single(input as WorkEvidence)
    const results = input.map(single)
    // A routine receipt attached to a live decision cannot hide that decision.
    if (results.length && results.every((result) => result === 'quiet')) return 'quiet'
    return results.includes('prioritize') ? 'prioritize' : 'normal'
  }
}

export function workAttention(s: Store, channel: string, evidence: Evidence, model?: ModelConfig): WorkAttention {
  return workPriorities(s, channel, model)(evidence)
}

/** Apply after the regular eligibility, freshness and urgency checks. The
 * caller supplies the existing order, a verified change and authorized rows.
 * This leaves source indexes, evidence, task state and review warnings intact. */
export function workBriefPolicy(s: Store, channel: string, model?: ModelConfig) {
  const attention = workPriorities(s, channel, model)
  return {
    attention,
    rank<T>(ordered: readonly T[], evidence: (item: T) => Evidence): T[] {
      const first: T[] = [],
        rest: T[] = []
      for (const item of ordered) {
        const priority = attention(evidence(item))
        if (priority === 'prioritize') first.push(item)
        else if (priority !== 'quiet') rest.push(item)
      }
      return [...first, ...rest]
    },
    interrupt(input: Evidence, update: { changed: boolean; urgent: boolean; kind?: FindingKind }) {
      if (!update.changed) return false
      const priority = attention(input)
      const actionable = update.kind === 'decision' || update.kind === 'blocked' || update.kind === 'request'
      return priority !== 'quiet' && (update.urgent || (priority === 'prioritize' && actionable))
    },
  }
}
