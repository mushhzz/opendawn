import type { Citation, Finding, Task } from '../../shared/app.ts'
import type { SourceItem } from '../../shared/connectors.ts'
import { isRemote, sameModel } from '../../shared/goals.ts'
import type { Connectors } from '../connectors/index.ts'
import { forBrief } from '../inbox.ts'
import { AppError, type Job, type Store } from '../store.ts'
import { thread } from './assess.ts'

type Kit = Pick<Connectors, 'list' | 'detail' | 'watchThread'>
const changed = () =>
  new AppError('A linked source changed or is unavailable. Check the task’s sources before continuing.', 409)

/** These are the same restrictions that applied when the task was found.
 * Check after every async boundary. An old citation does not grant new access. */
export function checkEvidence(s: Store, kit: Kit, sources: Citation[], startedAt: number, citations = false) {
  const accounts = new Map(kit.list().map((c) => [c.id, c]))
  if (forBrief(s, sources, startedAt, citations).length !== sources.length) throw changed()
  for (const ref of sources) {
    const c = accounts.get(ref.connectorId)
    if (
      !c?.sources.includes(ref.kind) ||
      ref.kind === 'tool' ||
      (c.work && !c.work.briefs) ||
      (c.apple && c.appleStatus !== 'connected')
    )
      throw changed()
    const row = ref as SourceItem
    if (row.sentByMe && !row.inInbox && !s.settings.sentMailBriefs) throw changed()
  }
}

export async function readEvidence(
  s: Store,
  kit: Kit,
  refs: Citation[],
  signal: AbortSignal,
  startedAt: number,
  selected: SourceItem[] = [],
  sent: ReadonlySet<string> = new Set(),
) {
  checkEvidence(s, kit, refs, startedAt, true)
  if (sent.size && !s.settings.sentMailBriefs) throw changed()
  const result = await Promise.all(
    refs.map(async (ref) => {
      // Including sent snippets in triage never grants a full sent-body read.
      const item = sent.has(ref.id)
        ? (await kit.watchThread(ref.id, signal, true)).items.find(
            (row) => row.id === ref.id && row.sentByMe && !row.body,
          )
        : (selected.find((i) => i.id === ref.id) ?? (await kit.detail(ref.id, signal, true, ref.kind)))
      signal.throwIfAborted()
      if (!item || item.id !== ref.id || item.kind !== ref.kind || item.connectorId !== ref.connectorId)
        throw changed()
      return item
    }),
  )
  checkEvidence(s, kit, result, startedAt)
  checkEvidence(s, kit, refs, startedAt, true)
  return result
}

export function sentEvidence(finding: Finding, additional: string[] = []) {
  return new Set([
    ...additional,
    ...finding.sources.flatMap((ref, n) => (finding.evidence?.[n]?.outgoing ? [ref.id] : [])),
  ])
}

/** Only the original task start can expand to the attached group automatically.
 * A later conversational question cannot turn its own text into a new grant. */
export function linkedFinding(s: Store, j: Job): Finding | undefined {
  const task = j.task && s.get('tasks', j.task)
  if (
    !task ||
    !task.finding ||
    !j.compose.sourceId ||
    task.sourceId !== j.compose.sourceId ||
    j.goalThread ||
    j.phone ||
    j.compose.text !== task.prompt ||
    task.channel !== j.compose.channel ||
    task.finding.sources[0]?.id !== task.sourceId ||
    isRemote(j.model)
  )
    return
  return task.finding
}

export function verifySelection(
  s: Store,
  kit: Kit,
  j: Job,
  finding: Finding,
  rows: SourceItem[],
  startedAt: number,
) {
  const current = linkedFinding(s, j)
  if (!current || current.revision !== finding.revision || !sameModel(s.settings.model, j.model)) throw changed()
  checkEvidence(s, kit, finding.sources, startedAt, true)
  checkEvidence(s, kit, rows, startedAt)
  for (const [n, ref] of finding.sources.entries()) {
    const row = rows[n]
    if (
      !row ||
      row.id !== ref.id ||
      row.connectorId !== ref.connectorId ||
      row.kind !== ref.kind ||
      (finding.evidence?.[n] && thread(row) !== finding.evidence[n].thread)
    )
      throw changed()
    // A detail read may use different body excerpts or MIME decoding. The
    // server-supplied timestamp and account/thread identity must still agree.
    if (ref.kind === 'mail' && Date.parse(row.date) !== Date.parse(ref.date)) throw changed()
  }
}

export function changedSince(task: Task, row: SourceItem) {
  const f = task.finding
  if (!f || row.kind !== 'mail' || !row.threadId || !f.threads.includes(thread(row))) return false
  if (f.sources.some((ref) => ref.id === row.id)) return false
  const dates = f.sources
    .filter((_, n) => f.evidence?.[n]?.thread === thread(row))
    .map((ref) => Date.parse(ref.date))
  return Date.parse(row.date) > (dates.length ? Math.max(...dates) : f.observedAt)
}
