import { randomUUID } from 'node:crypto'
import type { Router } from 'express'
import { z } from 'zod'
import { mainId, type Message } from '../../shared/app.ts'
import type { Connector } from '../../shared/connectors.ts'
import { isRemote, sameModel } from '../../shared/goals.ts'
import { watchDiagnostics, watchStatus, watchTime, type WatchView } from '../../shared/watches.ts'
import { hash } from '../proactive/assess.ts'
import { AppError, type Job, type Store } from '../store.ts'
import type { Stream } from '../worker.ts'
import { nextRead } from './engine.ts'
import { parseWatch, watchCandidate } from './model.ts'
import { authorized, baseline, watchCitation, type WatchSources } from './sources.ts'
import {
  active,
  deferred,
  insertWatch,
  updateWatch,
  visible,
  watches,
  watchChannel,
  watchTitle,
  type Watch,
} from './state.ts'

export { checkWatches, hasDueWatches, observeWatches } from './engine.ts'
export { watchCandidate } from './model.ts'

type Connections = Pick<WatchSources, 'list'>

function project(s: Store, connections: Connector[], w: Watch, blocked: ReturnType<typeof deferred>): WatchView {
  const valid = authorized(connections, w)
  const wait = w.status === 'watching' && valid ? blocked : undefined
  const next = w.status === 'watching' && valid && (!wait || wait.until)
  const result = w.result && s.get('messages', w.result)
  return {
    id: w.id,
    revision: w.revision,
    channel: w.channel,
    origin: w.origin,
    result: result && result.channel === w.channel && !result.internal ? result.id : undefined,
    sourceId: valid ? w.sourceId : undefined,
    title: watchTitle(w),
    condition: w.condition,
    output: w.output,
    status: w.status,
    createdAt: w.createdAt,
    deadline: w.deadline,
    checkedAt: w.checkedAt,
    nextCheck: next ? Math.max(w.nextCheck, wait?.until || 0) : undefined,
    diagnostic: active(w) && !valid ? 'access' : w.diagnostic,
    deferred: wait?.reason,
  }
}

export function listWatches(s: Store, kit: Connections, channel?: string, now = Date.now()) {
  const scope = channel || (s.settings.history ? undefined : mainId)
  const rows = watches(s).filter((w) => (!scope || scope === w.channel) && visible(s, w))
  if (!rows.length) return []
  const connections = kit.list()
  const blocked = deferred(s, now)
  return rows.sort((a, b) => Number(active(b)) - Number(active(a))).map((w) => project(s, connections, w, blocked))
}

const control = z.strictObject({ action: z.enum(['pause', 'resume', 'cancel']), revision: z.int().positive() })

export function changeWatch(s: Store, kit: Connections, id: string, body: unknown, now = Date.now()) {
  const { action, revision } = control.parse(body)
  return s.atomic(() => {
    const w = watches(s).find((row) => row.id === id)
    if (!w || !visible(s, w)) throw new AppError('This watch is no longer available.', 404)
    if (
      w.revision !== revision ||
      !active(w) ||
      (action === 'pause' && w.status !== 'watching') ||
      (action === 'resume' && w.status !== 'paused')
    )
      throw new AppError('This watch changed. Review its status and try again.', 409)
    if (action === 'resume' && !authorized(kit.list(), w))
      throw new AppError('Restore the original connection and its background permission first.', 409)
    const next = updateWatch(
      s,
      w,
      action === 'resume'
        ? { status: 'watching', diagnostic: 'baseline', nextCheck: now, failures: 0, observed: undefined }
        : action === 'pause'
          ? { status: 'paused', diagnostic: 'paused' }
          : { status: 'cancelled', diagnostic: 'cancelled', closedAt: now },
    )
    return project(s, kit.list(), next, deferred(s, now))
  })
}

export function registerWatches(api: Router, s: Store, kit: Connections) {
  api.get('/watches', (req, res) => {
    const channel = z.string().min(1).max(256).optional().parse(req.query.channel)
    res.json(listWatches(s, kit, channel))
  })
  api.post('/watches/:id', (req, res) => res.json(changeWatch(s, kit, req.params.id, req.body)))
}

const response = (text: string, w?: Watch): Partial<Message> => ({
  text,
  command: true,
  link: { type: 'tasks', tab: 'Scheduled' },
  ...(w && { sources: [watchCitation(w)] }),
})
const code = (w: Pick<Watch, 'id'>) => w.id.slice(0, 8)
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}@]+/gu, ' ')
    .trim()

function matching(s: Store, j: Job, rows: Watch[], target: string, changing: boolean) {
  const { quote, sourceId, text } = j.compose
  const quoted = quote && s.get('messages', quote)
  const reference =
    quoted && quoted.channel === j.compose.channel && !quoted.internal
      ? s.jobForMessage(quoted.id)?.input || quoted.id
      : undefined
  const codes = text.toLowerCase().match(/\b[a-f0-9]{8}\b/g) || []
  if (codes.length > 1) return []
  const [requested] = codes
  const name = plain(target)
    .replace(/^(?:the |my |this |that )?(?:watch (?:for )?)?/, '')
    .replace(/ watch$/, '')
  if (changing) {
    // A model that overlooks a name must not silently select the only watch.
    // Every substantive word must belong to the extracted target or the code.
    const qualifiers = plain(text)
      .split(' ')
      .filter(
        (word) =>
          !/^(?:please|could|would|can|you|i|like|to|me|my|our|this|that|the|it|a|for|of|on|off|back|now|thanks|watch|watches|watching|monitor|monitors|monitoring|pause|suspend|hold|disable|put|resume|unpause|continue|restart|enable|turn|cancel|remove|delete|stop|end|forget|code)$/.test(
            word,
          ),
      )
    if (qualifiers.some((word) => word !== requested && !name.split(' ').includes(word))) return []
  }
  return rows.filter((w) => {
    if (quote && w.origin !== reference && w.result !== quote) return false
    if (sourceId && w.sourceId !== sourceId) return false
    if (requested && code(w) !== requested) return false
    if (requested && name === requested) return true
    if (!name || /^(?:this|that|it|watch|watches|all|current|active|paused)$/.test(name)) return true
    const words = plain([watchTitle(w), s.get('messages', w.origin)?.text].join(' '))
    return (' ' + words + ' ').includes(' ' + name + ' ')
  })
}

function describe(w: WatchView, zone: string) {
  const due = w.deadline ? ' · Due ' + watchTime(w.deadline, zone) : ''
  const status = [watchDiagnostics[w.diagnostic], w.deferred && watchDiagnostics[w.deferred]]
    .filter(Boolean)
    .join(' ')
  return '**' + w.title + '** · ' + code(w) + ' · ' + watchStatus[w.status] + due + '\n\n' + status
}

function receipt(s: Store, w: Watch) {
  const action =
    w.output === 'draft'
      ? 'prepare a reply here for your review'
      : w.output === 'summary'
        ? 'summarize the update here'
        : 'let you know here'
  const deadline = w.deadline && watchTime(w.deadline, s.settings.timezone) + ' (' + s.settings.timezone + ')'
  const who = w.baseline.kind === 'gmail' && w.baseline.sender ? ' from the selected contact' : ''
  const detail =
    w.condition === 'silence'
      ? 'I’ll let you know here if I don’t see a reply' +
        who +
        ' in this Gmail conversation by ' +
        deadline +
        '. A reply closes the watch quietly.'
      : 'I’ll ' +
        action +
        (w.condition === 'change'
          ? ' when ' + watchTitle(w) + ' next changes.'
          : ' when I see a new incoming message' + who + ' in this Gmail conversation.') +
        (deadline ? ' If there’s no reply by ' + deadline + ', I’ll let you know.' : '')
  const pause = s.settings.background ? '' : ' Checks are paused while background work is off.'
  return response(
    detail +
      ' [1]' +
      (w.output === 'draft' ? ' Nothing will be sent.' : '') +
      pause +
      '\n\nWatch ' +
      code(w) +
      ' · Manage in Tasks → Scheduled.',
    w,
  )
}

function ordinary(s: Store, j: Job) {
  const { compose: c } = j
  const input = j.input && s.get('messages', j.input)
  return !!(
    j.mode === 'answer' &&
    !j.task &&
    !j.phone &&
    !j.routine &&
    !j.scheduled &&
    !j.scheduledBy &&
    !j.reference &&
    !j.threadOnly &&
    !j.goalThread &&
    !j.research &&
    !j.approvedUrl &&
    !j.extraContext &&
    !j.handoffGuard &&
    input &&
    input.channel === c.channel &&
    input.role === 'user' &&
    input.text === c.text &&
    input.status === 'done' &&
    !input.voice &&
    !input.internal &&
    !input.task &&
    !input.attachments?.length &&
    watchChannel(s, c.channel) &&
    Object.entries(c).every(
      ([key, value]) =>
        value === undefined ||
        ['text', 'channel', 'sourceId', 'quote', 'idempotencyKey'].includes(key) ||
        (key === 'intent' && value === 'chat') ||
        (key === 'attachments' && Array.isArray(value) && !value.length),
    )
  )
}

/** Returns a synchronous mutation. Run it in the worker's finish transaction,
 * after checking cancellation. No asynchronous grant can survive to a retry. */
export async function watchTurn(
  s: Store,
  kit: WatchSources,
  j: Job,
  stream: Stream,
  signal: AbortSignal,
  now = j.createdAt,
): Promise<(() => Partial<Message>) | undefined> {
  if (!j.watchRequest || !watchCandidate(j.compose.text)) return
  const retry = () =>
    response(
      'I couldn’t verify that watch request. Nothing changed. Try one event and one action, or manage watches in Tasks.',
    )
  if (!ordinary(s, j)) return retry
  if (isRemote(j.model))
    return () =>
      response(
        'Choose a local model to set up or manage a watch in chat. You can also manage existing watches in Tasks.',
      )
  signal.throwIfAborted()
  const { channel, text } = j.compose
  const workspace = s.workspaceId
  const zone = s.settings.timezone
  const history = s.settings.history
  const before = watches(s).filter((w) => w.channel === channel && visible(s, w))
  const valid = () => {
    signal.throwIfAborted()
    return (
      s.workspaceId === workspace &&
      s.settings.timezone === zone &&
      (j.compose.sourceId || s.settings.history === history) &&
      (!j.compose.quote || s.get('messages', j.compose.quote)?.channel === channel) &&
      sameModel(j.model, s.settings.model) &&
      ordinary(s, j)
    )
  }
  const parsed = await parseWatch(s, j.model, stream, signal, text, now)
  if (!valid() || !parsed) return retry
  if (parsed.operation !== 'create') {
    const matches = matching(s, j, before, parsed.target, parsed.operation !== 'status')
    if (parsed.operation === 'status')
      return () => {
        if (!valid()) return retry()
        const ids = new Set(matches.map((w) => w.id))
        const rows = listWatches(s, kit, channel, now).filter((w) => ids.has(w.id))
        return response(
          rows.length
            ? rows
                .slice(0, 8)
                .map((w) => describe(w, zone))
                .join('\n\n') + (rows.length > 8 ? '\n\nSee all watches in Tasks.' : '')
            : 'No matching watches in this conversation.',
        )
      }
    const choices = matches.filter(active)
    if (choices.length !== 1)
      return () =>
        response(
          choices.length
            ? 'More than one watch matches. Include the eight-character watch code or choose one in Tasks.'
            : 'I couldn’t find that active watch in this conversation.',
        )
    const [w] = choices
    return () => {
      if (!valid()) return retry()
      const next = changeWatch(s, kit, w.id, { action: parsed.operation, revision: w.revision }, now)
      return response(describe(next, zone))
    }
  }
  try {
    const { scope, current } = await baseline(
      s,
      kit,
      j,
      parsed,
      now,
      AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    )
    if (!valid()) return retry
    const pending = 'observed' in scope && !!scope.observed
    const watch: Watch = {
      ...scope,
      schema: 1,
      id: randomUUID(),
      revision: 1,
      channel,
      origin: j.input!,
      requestHash: hash(text),
      createdAt: now,
      status: 'watching',
      condition: parsed.condition,
      output: parsed.output,
      deadline: parsed.deadline,
      diagnostic: pending ? 'observed' : 'baseline',
      failures: 0,
      checkedAt: now,
      nextCheck: pending ? now : nextRead(now, parsed.deadline),
    }
    return () => {
      if (!valid() || !authorized(kit.list(), watch) || (current && !current())) return retry()
      const saved = insertWatch(s, watch)
      if (saved.id !== watch.id)
        return response(
          'That watch already exists.\n\n' + describe(project(s, kit.list(), saved, deferred(s, now)), zone),
          saved,
        )
      return receipt(s, watch)
    }
  } catch (error) {
    signal.throwIfAborted()
    const reason =
      error instanceof AppError
        ? error.message
        : 'I couldn’t verify one complete source. Attach the exact Gmail message or pull request and try again.'
    return () => response('I didn’t start a watch. ' + reason)
  }
}
