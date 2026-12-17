import type { WorkAttention, WorkMemory } from '../../shared/memory.ts'
import type { FindingKind } from '../../shared/app.ts'
import type { ModelConfig } from '../../shared/providers.ts'
import type { Store } from '../store.ts'
import { availableFacts } from './work-store.ts'
import { checkWorkGrant, workAccess } from './work-access.ts'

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

function phrases(text: string) {
  // A name in the local part or domain of a different address is not a match.
  const addresses = new Set<string>()
  if (text.includes('@')) {
    text = text.replace(/[^\s<>,;()[\]"]+/g, (part) => {
      if (!part.includes('@')) return part
      addresses.add(normalize(part).replace(/[!?.]+$/, ''))
      return ' '
    })
  }
  return { words: words(text), addresses }
}

function matchName(text: ReturnType<typeof phrases>, name: string, topic: boolean) {
  if (name.includes('@')) return text.addresses.has(normalize(name)) ? normalize(name) : undefined
  const subject = words(name).trim()
  if (!subject || subject.length < 2) return
  if (text.words.includes(' ' + subject + ' ')) return ' ' + subject + ' '
  if (!topic) return
  // A category like “receipts” also covers a single receipt. Do not stem
  // names or identifiers, where an extra letter can mean another client.
  const last = subject.split(' ').at(-1)!
  if (last.length < 4 || /(?:ss|us|is)$/.test(last)) return
  const other = subject.endsWith('s') ? subject.slice(0, -1) : subject + 's'
  if (text.words.includes(' ' + other + ' ')) return ' ' + other + ' '
}

/** Match longer names first. "Atlas Mobile" is one project, while
 * "Atlas and Atlas Mobile" deliberately mentions both. Never infer a link
 * from an alias shared by two subjects. */
export function matchingSubjects(text: string, items: WorkMemory[]) {
  const input = phrases(text)
  const terms = new Map<string, Set<WorkMemory>>()
  for (const item of items)
    for (const name of [item.name, ...item.aliases]) {
      const term = matchName(input, name, item.kind === 'topic')
      if (!term) continue
      if (!terms.has(term)) terms.set(term, new Set())
      terms.get(term)!.add(item)
    }
  const matches = new Set<WorkMemory>()
  let remaining = input.words
  for (const [term, entries] of [...terms].sort(([a], [b]) => b.length - a.length)) {
    if (!term.includes('@') && !remaining.includes(term)) continue
    if (entries.size > 1) return { matches: [...entries], ambiguous: true }
    matches.add([...entries][0])
    remaining = remaining.replaceAll(term, ' ')
  }
  return { matches: [...matches], ambiguous: false }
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
    const input = fields.filter((text): text is string => !!text).map(phrases)
    const match = (item: WorkMemory) =>
      input.some((text) =>
        [item.name, ...item.aliases].some((name) => matchName(text, name, item.kind === 'topic')),
      )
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
