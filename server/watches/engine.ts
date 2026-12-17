import type { SourceItem } from '../../shared/connectors.ts'
import { isRemote, sameModel } from '../../shared/goals.ts'
import { watchTime } from '../../shared/watches.ts'
import { ConnectorError } from '../connectors/common.ts'
import type { Store } from '../store.ts'
import type { Stream } from '../worker.ts'
import { suggest } from './model.ts'
import {
  authorized,
  Incomplete,
  observed,
  prChanges,
  readThread,
  replyHash,
  replies,
  superseded,
  watchCitation,
  type WatchSources,
} from './sources.ts'
import { deferred, updateWatch, visible, watches, type Watch } from './state.ts'

const minute = 60_000
const running = new WeakSet<Store>()

/** A safety net for providers without push. New observations can wake a watch
 * immediately. A deadline always takes priority over the ordinary next read. */
export function nextRead(now: number, deadline?: number) {
  return Math.min(now + 15 * minute, deadline ?? Infinity)
}

function due(s: Store, now: number) {
  if (running.has(s) || deferred(s, now)) return
  return watches(s)
    .filter((w) => w.status === 'watching' && w.nextCheck <= now && visible(s, w))
    .sort((a, b) => a.nextCheck - b.nextCheck || a.createdAt - b.createdAt)[0]
}

export function hasDueWatches(s: Store, now = Date.now()) {
  return !!due(s, now)
}

/** May run inside the caller's transaction. No inference, provider reads or
 * user-visible messages here. Repeated sightings of one revision do no work. */
export function observeWatches(s: Store, items: readonly SourceItem[], now = Date.now()) {
  if (!items.length || !s.settings.background || isRemote(s.settings.model)) return
  const rows = watches(s).filter((w) => w.status === 'watching' && visible(s, w))
  if (!rows.length) return
  s.atomic(() => {
    for (const w of rows) {
      let event: string | undefined
      let pendingReplyAt = w.pendingReplyAt
      for (const item of items) {
        const id = observed(w, item)
        if (!id) continue
        if (w.baseline.kind === 'gmail') {
          const at = Date.parse(item.date)
          if (at > now) continue
          pendingReplyAt = Math.min(pendingReplyAt ?? at, at)
        }
        event ??= id
      }
      if (!event || (event === w.observed && pendingReplyAt === w.pendingReplyAt)) continue
      updateWatch(s, w, {
        observed: event,
        pendingReplyAt,
        diagnostic: 'observed',
        nextCheck: Math.min(now, w.nextCheck),
      })
    }
  })
}

type Result = {
  diagnostic: 'answered' | 'reply' | 'change' | 'deadline' | 'late'
  item?: SourceItem
  changes?: string
  superseded?: boolean
}

async function inspect(
  kit: WatchSources,
  w: Watch,
  now: number,
  signal: AbortSignal,
): Promise<Result | undefined> {
  const base = w.baseline
  if (base.kind === 'github') {
    const item = await kit.detail(w.sourceId, signal, true, 'issue')
    const changes = prChanges(w, base, item)
    if (changes) return { diagnostic: 'change', item, changes }
    return
  }
  const { items, anchor } = await readThread(kit, w.sourceId, signal, base.requireSent)
  const incoming = replies(w, base, items, now)
  const match = incoming.find((i) => !w.deadline || Date.parse(i.date) <= w.deadline)
  if (match) {
    if (w.condition === 'silence') return { diagnostic: 'answered' }
    return { diagnostic: 'reply', item: match, superseded: superseded(match, items) }
  }
  // A message previously seen on time may disappear from the thread (for
  // example, while Gmail refreshes). Never turn conflicting evidence into a
  // no-reply alert, even if the only message still visible arrived late.
  if (w.pendingReplyAt !== undefined && (!incoming.length || !w.deadline || w.pendingReplyAt <= w.deadline))
    throw new Incomplete()
  if (w.deadline && now >= w.deadline) {
    return incoming.length ? { diagnostic: 'late', item: incoming[0] } : { diagnostic: 'deadline', item: anchor }
  }
}

const acknowledgement = 'Thanks for getting back to me. I appreciate the update.'
function notification(w: Watch, event: Result, zone: string, text?: string) {
  if (event.diagnostic === 'answered') return
  if (event.diagnostic === 'deadline' || event.diagnostic === 'late') {
    const when = watchTime(w.deadline!, zone)
    return event.diagnostic === 'late'
      ? 'I found a reply after the deadline of ' + when + '. [1]'
      : 'I couldn’t find a matching incoming reply in this Gmail conversation by ' + when + '. [1]'
  }
  if (event.diagnostic === 'change') {
    const title = w.baseline.kind === 'github' ? 'PR #' + w.baseline.number : 'Pull request'
    return '**' + title + ' changed** [1]\n\n' + event.changes + (text ? '\n\n' + text : '')
  }
  const arrived = 'A new message arrived in the Gmail conversation you asked me to watch. [1]'
  if (w.output === 'notify') return arrived
  if (w.output === 'summary') return arrived + (text ? '\n\n' + text : '\n\nOpen the source to review the update.')
  if (event.superseded)
    return (
      arrived +
      ' Another message arrived at the same time or later, so I skipped the draft. Open the latest email to reply.'
    )
  const body = text || acknowledgement
  return (
    arrived +
    '\n\n**' +
    (text ? 'Draft for review' : 'Suggested acknowledgement') +
    '**\n\n```text\n' +
    body +
    '\n```\n\nNothing was sent.'
  )
}

function lostAccess(s: Store, w: Watch) {
  updateWatch(s, w, { status: 'paused', diagnostic: 'access' })
}

/** One source per worker pass. The worker owns the local inference slot and
 * abort signal. No user prompt is re-enqueued and no action tool is available. */
export async function checkWatches(
  s: Store,
  kit: WatchSources,
  stream: Stream,
  signal: AbortSignal,
  now = Date.now(),
) {
  signal.throwIfAborted()
  const w = due(s, now)
  if (!w) return
  const start = Date.now()
  const model = s.settings.model
  const current = () => {
    signal.throwIfAborted()
    if (deferred(s, now + Date.now() - start) || !sameModel(model, s.settings.model)) return false
    const latest = watches(s).find((v) => v.id === w.id)
    if (!latest || latest.revision !== w.revision || latest.status !== 'watching' || !visible(s, latest))
      return false
    if (authorized(kit.list(), w)) return true
    lostAccess(s, w)
    return false
  }
  running.add(s)
  try {
    if (!current()) return
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
    let result: Result | undefined
    try {
      result = await inspect(kit, w, now, timeout)
      timeout.throwIfAborted()
    } catch (error) {
      if (!current()) return
      if (error instanceof ConnectorError && ['missing', 'denied', 'unauthorized'].includes(error.code)) {
        lostAccess(s, w)
        return
      }
      const retry = now + Math.min(60, 5 * 2 ** Math.min(w.failures, 4)) * minute
      updateWatch(s, w, {
        failures: w.failures + 1,
        diagnostic: error instanceof Incomplete ? 'incomplete' : 'unavailable',
        nextCheck: w.deadline && w.deadline > now ? Math.min(w.deadline, retry) : retry,
      })
      return
    }
    if (!current()) return
    if (!result) {
      updateWatch(s, w, {
        checkedAt: now,
        diagnostic: 'unchanged',
        failures: 0,
        nextCheck: nextRead(now, w.deadline),
      })
      return
    }
    let text: string | undefined
    if (
      result.item &&
      (result.diagnostic === 'reply' || result.diagnostic === 'change') &&
      w.output !== 'notify' &&
      !(result.superseded && w.output === 'draft')
    ) {
      text = await suggest(s, model, stream, signal, w.output, result.item, result.changes)
    }
    s.atomic(() => {
      if (!current()) return
      const message = notification(w, result, s.settings.timezone, text)
      const watchDraft =
        w.output === 'draft' && result.diagnostic === 'reply' && !result.superseded
          ? text || acknowledgement
          : undefined
      const receipt = message
        ? s.addMessage({
            role: 'assistant',
            channel: w.channel,
            quote: w.origin,
            text: message,
            watchDraft,
            command: true,
            sources: [watchCitation(w, result.item)],
          })
        : undefined
      updateWatch(s, w, {
        status: 'completed',
        closedAt: now,
        diagnostic: result.diagnostic,
        checkedAt: now,
        failures: 0,
        result: receipt?.id,
        replyHash:
          watchDraft && result.item && receipt ? replyHash(result.item, receipt.text, watchDraft) : undefined,
      })
    })
  } finally {
    running.delete(s)
  }
}
