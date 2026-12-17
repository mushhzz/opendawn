import { addressParser } from 'postal-mime'
import type { Citation, Message } from '../../shared/app.ts'
import type { Connector, SearchResult, SourceItem } from '../../shared/connectors.ts'
import type { Connectors } from '../connectors/index.ts'
import { validMailbox } from '../connectors/mail.ts'
import { hash, thread } from '../proactive/assess.ts'
import { AppError, type Job, type Store } from '../store.ts'
import type { Creation } from './model.ts'
import type { Baseline, Watch } from './state.ts'

export type WatchSources = Pick<Connectors, 'list' | 'search' | 'detail' | 'watchThread' | 'sentMailSource'>
type Gmail = Extract<Baseline, { kind: 'gmail' }>
type PullRequest = Extract<Baseline, { kind: 'github' }>

export class Incomplete extends Error {}
const mailHelp = 'Attach one Gmail message or reply to a chat with one Gmail source, then ask me again.'
const pullHelp = 'Attach one GitHub pull request or include its number and connected repository.'
const senderHelp = 'I couldn’t identify one sender in this thread. Include their email address in your request.'

function allowed(c: Connector, kind: Baseline['kind']) {
  if (c.work && !c.work.briefs) return false
  return kind === 'gmail'
    ? c.kind === 'google' && c.sources.includes('mail') && !!c.google?.services.includes('gmail')
    : c.kind === 'github' && c.sources.includes('issue') && !!c.work?.briefs
}
const grant = (c: Connector) => hash(c.id, c.createdAt, c.kind, c.name, c.work?.target)
export function authorized(connections: readonly Connector[], w: Pick<Watch, 'baseline' | 'connector' | 'grant'>) {
  return connections.some((c) => c.id === w.connector && allowed(c, w.baseline.kind) && grant(c) === w.grant)
}

/** Avoid retaining a sender, mailbox name, subject, body, snippet, URL or PR
 * description. The signed ID opens the current source in the ordinary viewer. */
export function watchCitation(w: Watch, item?: SourceItem): Citation {
  const pr = w.baseline.kind === 'github'
  return {
    id: item?.id || w.sourceId,
    kind: pr ? 'issue' : 'mail',
    title:
      w.baseline.kind === 'github'
        ? 'PR #' + w.baseline.number
        : item && item.id !== w.sourceId
          ? 'New email'
          : 'Gmail conversation',
    connectorId: w.connector,
    source: pr ? 'GitHub' : 'Gmail',
    date: item?.date || '',
    snippet: '',
  }
}

export function replyHash(item: SourceItem, text: string, draft: string) {
  return hash(item.connectorId, item.id, thread(item), item.date, item.from, item.title, item.snippet, text, draft)
}

export function superseded(match: SourceItem, items: SourceItem[]) {
  return items.some((i) => i.id !== match.id && Date.parse(i.date) >= Date.parse(match.date))
}

function mailbox(value?: string) {
  if (!value || value.length > 512) return
  const rows = addressParser(value, { flatten: true })
  if (rows.length !== 1) return
  try {
    return validMailbox(rows[0].address).toLowerCase()
  } catch {
    return
  }
}

function participant(c: Connector, items: SourceItem[], target: string) {
  const name = target
    .toLowerCase()
    .trim()
    .replace(/^(?:the|my|our) /, '')
  if (!name || /^(?:they|them|nobody|no[- ]?one|anyone|someone|anybody|this|that|thread|conversation)$/.test(name))
    return
  const others = new Map<string, string>()
  const owner = new Set([mailbox(c.name), ...items.filter((i) => i.sentByMe).map((i) => mailbox(i.from))])
  for (const item of items) {
    for (const label of item.sentByMe ? item.to || [] : [item.from || '']) {
      const address = mailbox(label)
      if (address && !owner.has(address))
        others.set(address, (others.get(address) || '') + ' ' + label.toLowerCase())
    }
  }
  const role = /^(?:supplier|vendor|client|customer|recipient|sender|contact|other person)$/.test(name)
  const matches = [...others.entries()].filter(([address, label]) =>
    name.includes('@')
      ? name === address
      : role || name.split(/\s+/).every((word) => label.split(/[^\p{L}\p{N}]+/u).includes(word)),
  )
  if (matches.length !== 1) throw new AppError(senderHelp)
  return hash(c.id, matches[0][0])
}

function complete(result: SearchResult) {
  if (result.errors.length || result.truncated || !result.items.length) throw new Incomplete()
  return result.items
}

/** Validate coverage even when the provider returns a successful HTTP status.
 * An absent anchor, unscoped row or unverifiable direction is never silence. */
export async function readThread(kit: WatchSources, sourceId: string, signal: AbortSignal, requireSent = false) {
  const items = complete(await kit.watchThread(sourceId, signal, requireSent))
  const anchor = items.find((i) => i.id === sourceId)
  if (
    !anchor?.threadId ||
    (requireSent && anchor.sentByMe !== true) ||
    items.length > 200 ||
    new Set(items.map((i) => i.id)).size !== items.length ||
    items.some(
      (i) =>
        !i.id ||
        i.kind !== 'mail' ||
        i.connectorId !== anchor.connectorId ||
        i.threadId !== anchor.threadId ||
        typeof i.sentByMe !== 'boolean' ||
        !Number.isFinite(Date.parse(i.date)),
    )
  )
    throw new Incomplete()
  return { items, anchor }
}

function matchesSender(base: Gmail, item: SourceItem) {
  const address = mailbox(item.from)
  return !!address && (!base.sender || hash(item.connectorId, address) === base.sender)
}

function newMail(w: Watch, base: Gmail, item: SourceItem) {
  return (
    item.kind === 'mail' &&
    !!item.id &&
    item.connectorId === w.connector &&
    !!item.threadId &&
    thread(item) === base.thread &&
    item.sentByMe === false &&
    Date.parse(item.date) >= w.createdAt &&
    !base.messages.includes(hash(item.id))
  )
}

export function replies(w: Watch, base: Gmail, rows: SourceItem[], now: number) {
  if (rows.some((i) => thread(i) !== base.thread || i.connectorId !== w.connector)) throw new Incomplete()
  return rows
    .filter((item) => {
      if (!newMail(w, base, item)) return false
      const address = mailbox(item.from)
      if (Date.parse(item.date) > now || !address) throw new Incomplete()
      return !base.sender || hash(item.connectorId, address) === base.sender
    })
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
}

export function prBaseline(item: SourceItem): PullRequest {
  const number = Number(item.title.match(/^PR #([1-9]\d{0,10})\b/)?.[1])
  const date = Date.parse(item.date)
  const [header, ...body] = (item.body || item.snippet.split(' — ')[0]).split('\n\n')
  const [state, ...labels] = header.split(' · ')
  if (item.kind !== 'issue' || !number || !Number.isFinite(date) || (state !== 'open' && state !== 'closed'))
    throw new Incomplete()
  return {
    kind: 'github',
    number,
    date,
    title: hash(item.title),
    summary: hash(item.snippet),
    state,
    draft: labels[0] === 'draft',
    labels: hash(labels.filter((v) => v !== 'draft').sort()),
    description: hash(item.body ? body.join('\n\n') : item.snippet.split(' — ').slice(1).join(' — ')),
  }
}

export function prChanges(w: Watch, base: PullRequest, item: SourceItem) {
  const next = prBaseline(item)
  if (
    item.id !== w.sourceId ||
    item.connectorId !== w.connector ||
    next.number !== base.number ||
    next.date < base.date
  )
    throw new Incomplete()
  const changes = [
    next.state !== base.state && (next.state === 'open' ? 'Reopened' : 'Closed'),
    next.draft !== base.draft && (next.draft ? 'Marked as draft' : 'No longer a draft'),
    next.title !== base.title && 'Title changed',
    next.labels !== base.labels && 'Labels changed',
    next.description !== base.description && 'Description changed',
  ].filter(Boolean)
  if (changes.length) return changes.join('. ') + '.'
  if (next.date !== base.date || next.summary !== base.summary)
    return 'GitHub reports an update. The visible title, description, labels and status look the same.'
}

/** Observations can only accelerate a narrowly scoped re-read. In particular,
 * snippets from a search are never sufficient evidence of a missed deadline. */
export function observed(w: Watch, item: SourceItem) {
  if (item.connectorId !== w.connector) return
  const base = w.baseline
  if (base.kind === 'gmail') {
    if (newMail(w, base, item) && matchesSender(base, item)) return hash(item.id)
  } else if (item.kind === 'issue' && item.id === w.sourceId) {
    const date = Date.parse(item.date)
    if (
      date >= base.date &&
      (date !== base.date || hash(item.title) !== base.title || hash(item.snippet) !== base.summary)
    )
      return hash(item.id, item.title, item.date, item.snippet)
  }
}

/** A quoted result wins over recency. An implicit reference can only use the
 * immediately preceding visible turn in the SAME channel, with history on. */
function context(s: Store, j: Job, now: number) {
  if (j.compose.quote) return s.get('messages', j.compose.quote)
  if (!s.settings.history || !j.input) return
  const row = s.db
    .prepare(
      `
    SELECT value FROM items WHERE kind='messages' AND json_extract(value,'$.channel')=?
    AND NOT coalesce(json_extract(value,'$.internal'),0)
    AND rowid < (SELECT rowid FROM items WHERE kind='messages' AND id=?) ORDER BY rowid DESC LIMIT 1
  `,
    )
    .get(j.compose.channel, j.input)
  if (row) {
    const prior = JSON.parse(String(row.value)) as Message
    if (prior.updatedAt >= now - 30 * 60_000 && prior.role === 'assistant') return prior
  }
}

type Selection = { sourceId: string; connector?: string; requireSent?: boolean; current?: () => boolean }

/** A send also publishes a separate success message. When the user quotes
 * that message, require a single approved receipt from that same transaction
 * window, channel and task. A mention of a send in chat is never sufficient. */
function sentReceipt(s: Store, m: Message) {
  if (m.role !== 'assistant' || m.internal || m.status !== 'done') return
  let id = m.approval
  if (!id && m.text) {
    const matches = s.db
      .prepare(
        `
      SELECT id FROM items WHERE kind='approvals' AND json_extract(value,'$.channel')=?
        AND json_extract(value,'$.task') IS ? AND json_extract(value,'$.state')='approved'
        AND json_extract(value,'$.action.type')='send_email' AND json_extract(value,'$.result.message')=?
        AND json_extract(value,'$.updatedAt') BETWEEN ? AND ? LIMIT 2
    `,
      )
      .all(m.channel, m.task || null, m.text, m.createdAt - 1000, m.createdAt + 1)
    if (matches.length === 1) id = String(matches[0].id)
  }
  const a = id && s.get('approvals', id)
  if (
    a &&
    a.channel === m.channel &&
    a.task === m.task &&
    a.state === 'approved' &&
    a.action.type === 'send_email' &&
    a.result?.id
  )
    return { id: a.id, sent: a.result.id, connector: a.action.connectorId }
}

function cited(
  s: Store,
  kit: WatchSources,
  j: Job,
  input: Creation,
  now: number,
  number?: number,
): Selection | undefined {
  const { sourceId, quote, channel } = j.compose
  const help = input.condition === 'change' ? pullHelp : mailHelp
  if (sourceId && quote) throw new AppError(help)
  if (sourceId) return { sourceId }
  const prior = context(s, j, now)
  if (prior?.channel !== channel || prior.internal || prior.status !== 'done') {
    if (quote) throw new AppError(help)
    return
  }
  const current = () => {
    const after = context(s, j, now)
    return (
      after?.id === prior.id && after.updatedAt === prior.updatedAt && !after.internal && after.channel === channel
    )
  }
  if (input.condition !== 'change') {
    const receipt = sentReceipt(s, prior)
    if (receipt)
      return {
        sourceId: kit.sentMailSource(receipt.connector, receipt.sent),
        connector: receipt.connector,
        requireSent: true,
        current: () => {
          if (!current()) return false
          const live = sentReceipt(s, prior)
          return live?.id === receipt.id && live.connector === receipt.connector && live.sent === receipt.sent
        },
      }
    if (prior.approval) throw new AppError(mailHelp)
  }
  const rows =
    prior.sources?.filter((i) =>
      input.condition === 'change'
        ? i.kind === 'issue' &&
          /^PR #\d+\b/.test(i.title) &&
          (!number || i.title.match(/^PR #(\d+)\b/)?.[1] === String(number))
        : i.kind === 'mail',
    ) || []
  if (rows.length === 1) return { sourceId: rows[0].id, connector: rows[0].connectorId, current }
  if (quote || rows.length > 1) throw new AppError(help)
}

function pullReference(text: string) {
  const urls = [...text.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d{0,10})\b/gi)]
  const numbers = [...text.matchAll(/(?:\b(?:pr|pull request)\s*#?\s*|#)([1-9]\d{0,10})\b/gi)]
  const repos = [...text.matchAll(/(?:^|\s)([\w.-]+\/[\w.-]+)(?=#|\b)/gi)]
  if (urls.length + numbers.length > 1 || urls.length + repos.length > 1) throw new AppError(pullHelp)
  return {
    number: Number(urls[0]?.[2] || numbers[0]?.[1]) || undefined,
    repo: (urls[0]?.[1] || repos[0]?.[1])?.toLowerCase(),
  }
}

async function select(
  s: Store,
  kit: WatchSources,
  j: Job,
  input: Creation,
  now: number,
  signal: AbortSignal,
): Promise<Selection> {
  const { text } = j.compose
  if (input.condition === 'change') {
    const { number, repo } = pullReference(text)
    const selected = cited(s, kit, j, input, now, number)
    if (selected) return selected
    const choices = kit
      .list()
      .filter((c) => allowed(c, 'github') && (!repo || c.work!.target.toLowerCase() === repo))
    if (!number || choices.length !== 1) throw new AppError(pullHelp)
    const connectorId = choices[0].id
    const hits = complete(
      await kit.search('#' + number, {
        kind: 'issue',
        provider: 'github',
        connectorId,
        background: true,
        limit: 1,
        signal,
      }),
    )
    if (
      hits.length !== 1 ||
      hits[0].connectorId !== connectorId ||
      hits[0].kind !== 'issue' ||
      !hits[0].title.startsWith('PR #' + number + ' ')
    )
      throw new AppError(pullHelp)
    return { sourceId: hits[0].id, connector: connectorId }
  }
  const selected = cited(s, kit, j, input, now)
  if (selected) return selected
  // No contact graph or global account search. Only a literal, safe mailbox
  // and one connected Gmail account can resolve a thread without a selection.
  const address = input.target.trim().toLowerCase()
  const accounts = kit.list().filter((c) => allowed(c, 'gmail'))
  if (accounts.length !== 1 || !/^[a-z0-9_.+-]+@[a-z0-9.-]+$/i.test(address) || mailbox(address) !== address)
    throw new AppError(mailHelp)
  const connectorId = accounts[0].id
  const hits = complete(
    await kit.search('{from:' + address + ' to:' + address + '} -in:drafts -in:spam -in:trash', {
      provider: 'google',
      kind: 'mail',
      connectorId,
      background: true,
      limit: 8,
      signal,
      from: new Date(now - 30 * 86_400_000).toISOString(),
    }),
  )
  if (
    hits.length > 8 ||
    hits.some(
      (i) => i.kind !== 'mail' || i.connectorId !== connectorId || !i.threadId || i.threadId !== hits[0].threadId,
    )
  )
    throw new AppError(mailHelp)
  return { sourceId: hits[0].id, connector: connectorId }
}

export async function baseline(
  s: Store,
  kit: WatchSources,
  j: Job,
  input: Creation,
  now: number,
  signal: AbortSignal,
) {
  const kind = input.condition === 'change' ? 'github' : 'gmail'
  const connections = kit.list().filter((c) => allowed(c, kind))
  if (!connections.length)
    throw new AppError(
      kind === 'github'
        ? 'Connect a GitHub repository and allow background checks before watching a pull request.'
        : 'Connect Gmail with mail access before watching a conversation.',
    )
  const { sourceId, connector, requireSent, current } = await select(s, kit, j, input, now, signal)
  const selected = connections.filter((c) => !connector || c.id === connector)
  if (!selected.length || (current && !current())) throw new Incomplete()
  signal.throwIfAborted()
  if (kind === 'github') {
    const item = await kit.detail(sourceId, signal, true, 'issue')
    const c = selected.find((c) => c.id === item.connectorId)
    const { number, repo } = pullReference(j.compose.text)
    const baseline = prBaseline(item)
    if (
      !c ||
      item.id !== sourceId ||
      (number && number !== baseline.number) ||
      (repo && repo !== c.work!.target.toLowerCase())
    )
      throw new AppError(pullHelp)
    return { current, scope: { baseline, sourceId, grant: grant(c), connector: c.id } }
  }
  const { items, anchor } = await readThread(kit, sourceId, signal, requireSent)
  const c = selected.find((c) => c.id === anchor.connectorId)
  if (!c) throw new AppError(mailHelp)
  const addresses = j.compose.text.match(/[\w.+-]+@[\w.-]+\.\w+/g)
  if (addresses && (addresses.length !== 1 || input.target.toLowerCase() !== addresses[0].toLowerCase()))
    throw new AppError(senderHelp)
  const baseline: Gmail = {
    kind: 'gmail',
    thread: thread(anchor),
    requireSent: !!requireSent,
    // The job can sit in the queue or wait for local inference while a reply
    // arrives. Only prior messages and the selected anchor are baseline.
    messages: items.filter((i) => i.id === sourceId || Date.parse(i.date) <= now).map((i) => hash(i.id)),
    sender: participant(c, items, input.target),
  }
  const incoming = items
    .filter((i) => i.id !== sourceId && !i.sentByMe && Date.parse(i.date) > now && matchesSender(baseline, i))
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))[0]
  const pending = incoming ? { observed: hash(incoming.id), pendingReplyAt: Date.parse(incoming.date) } : {}
  return { current, scope: { baseline, sourceId, grant: grant(c), connector: c.id, ...pending } }
}
