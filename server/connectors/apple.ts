import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type {
  ActionResult,
  AppleChangeRequest,
  AppleService,
  Connector,
  ConnectorProposal,
  SearchResult,
  SourceItem,
} from '../../shared/connectors.ts'
import { AppleChannel } from './apple-channel.ts'
import {
  appleOptions,
  appleReceipt,
  changedAppleItem,
  prepareAppleChange,
  type ChangeCommand,
} from './apple-change.ts'
import { basicItem, check, compact, ConnectorError, singleLine, snippet, timeout } from './common.ts'
import type { ConnectionStore } from './storage.ts'
import { bounds, DATE, DAY, instant, type Search, zone } from './time.ts'

const service = z.enum(['calendar', 'reminders'])
const when = z.union([z.number().int().min(-62_135_596_800_000).max(253_402_300_799_999), z.string().regex(DATE)])
const row = z
  .object({
    id: z.string().min(1).max(2048),
    title: z.string().max(1024),
    text: z.string().max(20_000),
    list: z.string().max(1024).optional(),
    location: z.string().max(1024).optional(),
    start: when.optional(),
    end: when.optional(),
    due: when.optional(),
    updated: z.number().int().optional(),
    receipt: appleReceipt.optional(),
  })
  .strict()
const messages = z.discriminatedUnion('type', [
  z.object({ type: z.literal('status'), allowed: z.array(service).max(2) }).strict(),
  z.object({ type: z.literal('enable'), id: z.string().uuid(), service }).strict(),
  z
    .object({
      type: z.literal('grant'),
      id: z.string().uuid(),
      service,
      connectorId: z.string().uuid(),
      destination: z.string().max(520).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('changed'),
      id: z.string().uuid(),
      code: z.enum(['saved', 'cancelled', 'expired', 'inactive', 'invalid', 'stale', 'busy', 'failed']),
    })
    .strict(),
  z
    .object({
      type: z.literal('created'),
      id: z.string().uuid(),
      code: z.enum(['saved', 'cancelled', 'expired', 'inactive', 'invalid', 'stale', 'busy', 'failed']),
    })
    .strict(),
  z
    .object({
      type: z.literal('result'),
      id: z.string().uuid(),
      items: z.array(row).max(50),
      truncated: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal('error'),
      id: z.string().uuid(),
      code: z.enum(['denied', 'missing', 'failed', 'busy']),
    })
    .strict(),
])
type Message = z.infer<typeof messages>
type Page = Extract<Message, { type: 'result' }>
const offline = 'Open OpenDawn on this Mac to read Apple sources. Reload the workspace if it is already open.'
const denied = 'Check OpenDawn access in System Settings → Privacy & Security, then reconnect this plugin.'
const failed = 'This Mac could not load the requested items. Try a shorter date range or reconnect.'
const names = { calendar: 'Apple Calendar', reminders: 'Apple Reminders' }
const stale = 'Apple creation access changed. Enable creation in the Mac app and review a new item.'
const uncertain = 'OpenDawn couldn’t confirm the save. Check the Apple app before creating another item.'
type Grant = { id: string; connectorId: string; destination: string }
type CreationResult = Extract<Message, { type: 'created' }>['code']

function source(c: Connector, item: z.infer<typeof row>, timeZone: string, detail: boolean): SourceItem {
  const isEvent = c.apple === 'calendar'
  const primary = isEvent ? item.start : item.due
  check(
    !isEvent || (primary !== undefined && item.end !== undefined && typeof primary === typeof item.end),
    failed,
    'provider',
  )
  const date =
    primary === undefined ? item.updated : typeof primary === 'number' ? primary : instant(primary, timeZone)
  check(date !== undefined && Number.isFinite(new Date(date).valueOf()), failed, 'provider')
  if (isEvent && item.end !== undefined) {
    const end = typeof item.end === 'number' ? item.end : instant(item.end, timeZone)
    check(typeof primary === 'string' ? end > date : end >= date, failed, 'provider')
  }
  const stamp = (v?: number | string) => (typeof v === 'number' ? new Date(v).toISOString() : v)
  const label = detail && item.receipt ? item.title : compact(item.title)
  const fields = isEvent
    ? { start: stamp(primary), end: stamp(item.end), location: compact(item.location ?? '') || undefined }
    : { due: stamp(primary) }
  return {
    ...basicItem(c, isEvent ? 'event' : 'reminder', item.id),
    ...fields,
    title: label || (isEvent ? 'Untitled event' : 'Untitled reminder'),
    list: compact(item.list ?? '') || undefined,
    date: new Date(date).toISOString(),
    allDay: typeof primary === 'string',
    snippet: snippet(item.text),
    ...(detail ? { body: item.text } : {}),
  }
}

/** Only the authenticated local socket can register a source. There is deliberately no HTTP enable API. */
export class Apple {
  readonly #store: ConnectionStore
  readonly #dir: string
  readonly #changed: () => void
  readonly #channel: AppleChannel
  #allowed?: Set<AppleService>
  readonly #pending = new Map<string, { service: AppleService; complete: (answer: Page | Error) => void }>()
  readonly #grants = new Map<AppleService, Grant>()
  readonly #reviews = new Map<string, ChangeCommand>()
  #creation?: {
    id: string
    type: 'create' | 'change'
    service: AppleService
    complete: (code: CreationResult) => void
  }

  constructor(store: ConnectionStore, dir: string, changed: () => void) {
    this.#store = store
    this.#dir = dir
    this.#changed = changed
    this.#channel = new AppleChannel({
      ready: () =>
        this.#store.list().flatMap((c) => {
          if (c.kind !== 'apple' || !c.apple) return []
          try {
            this.#store.secret(c, 'apple')
            return [c.apple]
          } catch {
            return []
          }
        }),
      receive: (message) => this.#receive(messages.parse(message)),
      detached: () => this.#detach(true),
    })
  }

  serve(port: number) {
    this.#channel.serve(this.#dir, port)
  }
  workspaceProof(challenge: string, port: number) {
    return this.#channel.workspaceProof(challenge, port)
  }
  get available() {
    return this.#allowed !== undefined
  }
  status(c: Connector): Connector {
    if (!c.apple) return c
    const grant = this.#grants.get(c.apple)
    const appleDestination =
      grant?.connectorId === c.id && this.#allowed?.has(c.apple) ? grant.destination : undefined
    return {
      ...c,
      appleStatus: !this.#allowed ? 'offline' : this.#allowed.has(c.apple) ? 'connected' : 'denied',
      appleDestination,
      actions: appleDestination ? [c.apple === 'calendar' ? 'create_event' : 'create_reminder'] : [],
    }
  }

  /** Only a digest of the per-session nonce is stored with the signed proposal. */
  authorization(c: Connector): string {
    this.#store.secret(c, 'apple')
    const grant = c.apple && this.#grants.get(c.apple)
    check(c.apple && this.#allowed?.has(c.apple) && grant?.connectorId === c.id, stale, 'denied')
    return createHash('sha256').update(grant.id).digest('base64url')
  }

  #revoke(key: AppleService) {
    this.#grants.delete(key)
    for (const [id, pending] of this.#reviews) if (pending.review.service === key) this.#reviews.delete(id)
    if (this.#creation?.service === key) {
      this.#channel.send({ type: 'cancel', id: this.#creation.id })
      this.#creation.complete('failed')
    }
  }

  #configure(message: Extract<Message, { type: 'grant' }>) {
    const { service, id, connectorId, destination } = message
    try {
      const connector = this.#store.get(connectorId)
      check(this.#allowed?.has(service) && connector.apple === service, stale, 'denied')
      this.#store.secret(connector, 'apple')
      this.#revoke(service)
      const grant =
        destination === undefined
          ? undefined
          : { id: randomUUID(), connectorId, destination: singleLine(destination, 520, 'Apple destination') }
      if (grant) this.#grants.set(service, grant)
      this.#channel.send({ type: 'grant', id, connectorId, grant: grant?.id })
      this.#changed()
    } catch {
      this.#channel.send({ type: 'grant', id })
    }
  }

  #receive(message: Message) {
    if (message.type === 'status') {
      const next = new Set(message.allowed)
      const prev = this.#allowed
      this.#allowed = next
      for (const key of this.#grants.keys()) if (!next.has(key)) this.#revoke(key)
      for (const [id, read] of this.#pending) {
        if (!next.has(read.service)) {
          this.#channel.send({ type: 'cancel', id })
          read.complete(new ConnectorError(denied, 'denied'))
        }
      }
      if (!prev || prev.size !== next.size || [...next].some((key) => !prev.has(key))) this.#changed()
    } else if (message.type === 'grant') {
      this.#configure(message)
    } else if (message.type === 'created' || message.type === 'changed') {
      if (this.#creation?.id === message.id && (this.#creation.type === 'change') === (message.type === 'changed'))
        this.#creation.complete(message.code)
    } else if (message.type === 'enable') {
      const { service, id } = message
      check(this.#allowed, offline, 'offline')
      let connectorId: string | undefined
      try {
        const current = this.#store.list().find((c) => c.kind === 'apple' && c.apple === service)
        const c: Connector = current ?? {
          kind: 'apple',
          apple: service,
          name: names[service],
          id: randomUUID(),
          createdAt: new Date().toISOString(),
          sources: [service === 'calendar' ? 'event' : 'reminder'],
          actions: [],
        }
        this.#store.insert(c, { kind: 'apple' }, current?.id)
        this.#revoke(service)
        this.#allowed.add(service)
        connectorId = c.id
      } catch {
        /* Never pass database errors over the native bridge. */
      }
      this.#channel.send({ type: 'enabled', id, connectorId })
      if (connectorId) this.#changed()
    } else if (message.type === 'result') {
      this.#pending.get(message.id)?.complete(message)
    } else {
      const errors = {
        denied: new ConnectorError(denied, 'denied'),
        missing: new ConnectorError('This item was removed or changed. Search again.', 'missing'),
        failed: new ConnectorError(failed, 'provider'),
        busy: new ConnectorError('This Mac is busy. Please try again shortly.', 'provider'),
      }
      this.#pending.get(message.id)?.complete(errors[message.code])
    }
  }

  #detach(notify: boolean) {
    const previous = this.available
    this.#allowed = undefined
    this.#grants.clear()
    this.#reviews.clear()
    this.#creation?.complete('failed')
    for (const read of this.#pending.values()) read.complete(new ConnectorError(offline, 'offline'))
    if (notify && previous) this.#changed()
  }
  close() {
    this.#channel.close()
    this.#detach(false)
  }
  reset() {
    this.#channel.reset()
    this.#detach(false)
  }
  forget(service: AppleService) {
    this.#allowed?.delete(service)
    this.#revoke(service)
    for (const read of this.#pending.values()) {
      if (read.service === service)
        read.complete(new ConnectorError('This connection has been disconnected.', 'missing'))
    }
    this.#channel.send({ type: 'disable', service })
  }

  async #read(c: Connector, payload: object, signal?: AbortSignal): Promise<Page> {
    this.#store.secret(c, 'apple')
    const deadline = timeout(12_000, signal)
    deadline.throwIfAborted()
    check(c.apple && this.#allowed, offline, 'offline')
    check(this.#allowed.has(c.apple), denied, 'denied')
    const service = c.apple
    check(this.#pending.size < 8, 'This Mac is busy. Please try again shortly.', 'provider')
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const stop = () => {
        this.#channel.send({ type: 'cancel', id })
        complete(
          signal?.aborted
            ? new ConnectorError('Apple source request was cancelled.', 'offline')
            : new ConnectorError('Apple source timed out. Try a shorter date range.', 'offline'),
        )
      }
      const complete = (answer: Page | Error) => {
        this.#pending.delete(id)
        deadline.removeEventListener('abort', stop)
        if (signal?.aborted) reject(signal.reason)
        else if (answer instanceof Error) reject(answer)
        else resolve(answer)
      }
      this.#pending.set(id, { service, complete })
      deadline.addEventListener('abort', stop, { once: true })
      if (!this.#channel.send({ id, service: c.apple, ...payload }))
        complete(new ConnectorError(offline, 'offline'))
    })
  }

  async search(c: Connector, s: Search): Promise<SearchResult> {
    const options = bounds(s, c.apple === 'calendar' ? 'event' : 'reminder')
    const limit = Math.min(50, s.limit)
    const capped =
      c.apple === 'calendar' &&
      options.from !== undefined &&
      options.until !== undefined &&
      options.until - options.from > 730 * DAY
    if (capped) options.until = options.from! + 730 * DAY
    const page = await this.#read(
      c,
      { type: 'search', query: s.query, timeZone: s.timeZone, limit, ...options },
      s.signal,
    )
    check(page.items.length <= limit, failed, 'provider')
    return {
      items: page.items.map((item) => source(c, item, s.timeZone, false)),
      errors: [],
      truncated: capped || page.truncated,
    }
  }

  async detail(c: Connector, key: string, signal: AbortSignal, selectedZone?: string): Promise<SourceItem> {
    const timeZone = zone(selectedZone)
    const page = await this.#read(c, { type: 'detail', key, timeZone }, signal)
    check(page.items.length === 1 && page.items[0].id === key, failed, 'provider')
    const row = page.items[0]
    const item = source(c, row, timeZone, true)
    const grant = c.apple && this.#grants.get(c.apple)
    if (row.receipt && grant?.connectorId === c.id) item.appleChange = appleOptions(item, row.receipt, grant.id)
    return item
  }

  /** Only this dedicated source-detail route can prepare a change. It is never a model action. */
  async reviewChange(
    input: AppleChangeRequest,
    signal: AbortSignal,
    selectedZone?: string,
    checkStart?: (start: string) => void,
  ) {
    const [id, kind, key] = this.#store.parseId(input.sourceId)
    const c = this.#store.get(id)
    const service = c.apple
    check(
      c.kind === 'apple' &&
        service &&
        c.sources.includes(kind) &&
        kind === (service === 'calendar' ? 'event' : 'reminder'),
      changedAppleItem,
      'denied',
    )
    const grant = this.#grants.get(service)
    check(grant?.connectorId === id, changedAppleItem, 'denied')
    const timeZone = zone(selectedZone)
    const page = await this.#read(c, { type: 'detail', key, timeZone }, signal)
    signal.throwIfAborted()
    const row = page.items[0]
    check(
      page.items.length === 1 &&
        !page.truncated &&
        row?.id === key &&
        row.receipt &&
        this.#grants.get(service) === grant,
      changedAppleItem,
      'denied',
    )
    const item = source(c, row, timeZone, true)
    const pending = prepareAppleChange(service, grant.destination, grant.id, item, row.receipt, input)
    if ('start' in pending.action && pending.action.start) checkStart?.(pending.action.start)
    for (const [id, old] of this.#reviews) {
      if (old.review.expiresAt <= Date.now() || old.action.receipt === row.receipt.nonce) this.#reviews.delete(id)
    }
    check(this.#reviews.size < 16, 'Finish or cancel an existing Apple review first.')
    this.#reviews.set(pending.review.id, pending)
    return { ...pending.review }
  }

  cancelChange(id: string) {
    this.#reviews.delete(id)
  }

  async confirmChange(
    id: string,
    signal: AbortSignal,
    checkStart?: (start: string) => void,
  ): Promise<ActionResult> {
    const pending = this.#reviews.get(id)
    this.#reviews.delete(id)
    check(
      pending && pending.review.expiresAt > Date.now(),
      'This review expired or was already used. Reopen the source.',
      'denied',
    )
    const { review, action, key, preview } = pending
    const service = review.service
    const connection = this.#store.get(action.connectorId)
    this.#store.secret(connection, 'apple')
    const grant = this.#grants.get(service)
    check(
      connection.apple === service &&
        grant?.connectorId === connection.id &&
        grant.id === pending.grant &&
        this.#allowed?.has(service),
      changedAppleItem,
      'denied',
    )
    if ('start' in action && action.start) checkStart?.(action.start)
    await this.#dispatch('change', id, service, grant, { key, action, preview }, signal)
    const noun = service === 'calendar' ? 'Event' : 'Reminder'
    return { message: noun + (review.operation === 'delete' ? ' deleted.' : ' rescheduled.') }
  }

  async #dispatch(
    type: 'create' | 'change',
    id: string,
    key: AppleService,
    grant: Grant,
    fields: object,
    signal: AbortSignal,
  ) {
    check(!this.#creation, 'Finish the current Apple review on this Mac first.', 'denied')
    signal.throwIfAborted()
    const deadline = timeout(55_000, signal)
    const code = await new Promise<CreationResult>((resolve) => {
      const stop = () => {
        this.#channel.send({ type: 'cancel', id })
        complete('failed')
      }
      const complete = (answer: CreationResult) => {
        deadline.removeEventListener('abort', stop)
        this.#creation = undefined
        resolve(answer)
      }
      this.#creation = { id, type, service: key, complete }
      deadline.addEventListener('abort', stop, { once: true })
      if (!this.#channel.send({ type, id, service: key, grant: grant.id, ...fields })) complete('failed')
    })
    if (code === 'saved') return
    if (code === 'stale' && type === 'create' && this.#grants.get(key) === grant) {
      this.#revoke(key)
      this.#changed()
    }
    const errors: Record<Exclude<CreationResult, 'saved'>, string> = {
      stale: type === 'create' ? stale : changedAppleItem,
      invalid: 'The Apple item didn’t match its review. Prepare a new item.',
      cancelled:
        type === 'create'
          ? 'Cancelled on your Mac. Nothing was created.'
          : 'Cancelled on your Mac. Nothing was changed.',
      expired: 'The Mac confirmation expired. Prepare a new review to try again.',
      inactive: 'Bring the OpenDawn Mac window to the front and prepare a new review.',
      busy: 'Finish the current Apple review on your Mac first.',
      failed:
        type === 'create'
          ? uncertain
          : 'OpenDawn couldn’t confirm the change. Check the Apple app before trying again.',
    }
    throw new ConnectorError(
      errors[code],
      code === 'cancelled' ? 'cancelled' : code === 'failed' ? 'provider' : 'denied',
    )
  }

  /** Caller has verified the signature and durably consumed the proposal and approval IDs. */
  async execute(c: Connector, proposal: ConnectorProposal, signal: AbortSignal): Promise<ActionResult> {
    const { id, action, preview } = proposal
    check(c.apple && this.authorization(c) === proposal.appleGrant, stale, 'denied')
    const key = c.apple
    const grant = this.#grants.get(key)!
    await this.#dispatch('create', id, key, grant, { action, preview }, signal)
    return { message: (key === 'calendar' ? 'Event' : 'Reminder') + ' created in ' + grant.destination + '.' }
  }
}
