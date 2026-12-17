import { addressParser, decodeWords } from 'postal-mime'
import type {
  ActionResult,
  Connector,
  ConnectorAction,
  SearchResult,
  SourceItem,
  SourceKind,
} from '../../shared/connectors.ts'
import {
  basicItem,
  check,
  clip,
  compact,
  ConnectorError,
  describe,
  plain,
  pool,
  readBody,
  readBytes,
  readJson,
  record,
  request,
  snippet,
  stringValue,
  timeout,
} from './common.ts'
import { GoogleAuth } from './google-auth.ts'
import { encodeMessage } from './mail.ts'
import type { DisplayMail } from './mail-view.ts'
import {
  canReply,
  changedReply,
  disconnectedReply,
  gmailDetail,
  gmailOriginal,
  GmailReplyBlocked,
  unavailableReply,
} from './gmail-reply.ts'
import { SourceParser } from './parser.ts'
import { bounds, DATE, inRange, instant, mailSlice, type Search, validMailCursor } from './time.ts'

const MAIL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages'
const EVENTS = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const FILES = 'https://www.googleapis.com/drive/v3/files'
const FIELDS = 'id,name,description,mimeType,webViewLink,modifiedTime'
const EXPORTS = new Map([
  ['application/vnd.google-apps.document', 'text/plain'],
  ['application/vnd.google-apps.spreadsheet', 'text/csv'],
  ['application/vnd.google-apps.presentation', 'text/plain'],
])

type Data = Record<string, unknown>
type Get = (url: URL | string) => Promise<Response>

function id(value: unknown): string {
  check(
    typeof value === 'string' && /^[A-Za-z0-9_-]{1,1024}$/.test(value),
    'Google returned an invalid identifier.',
    'provider',
  )
  return value
}

export { id as googleId }

function url(value: unknown): string | undefined {
  const link = URL.parse(stringValue(value))
  if (
    link &&
    !link.username &&
    !link.password &&
    link.protocol === 'https:' &&
    ['calendar.google.com', 'www.google.com', 'drive.google.com', 'docs.google.com'].includes(link.host)
  )
    return link.href
}

function collection(value: unknown): Data[] {
  if (value === undefined) return []
  check(Array.isArray(value) && value.every(record), 'Google returned an invalid collection.', 'provider')
  return value
}

function mailUrl(account: string, thread: string): string {
  return 'https://mail.google.com/mail/?authuser=' + encodeURIComponent(account) + '#all/' + id(thread)
}

function emailItem(connector: Connector, message: Data): SourceItem {
  const headers = collection(record(message.payload) ? message.payload.headers : undefined)
  const header = (key: string) =>
    compact(decodeWords(stringValue(headers.find((h) => stringValue(h.name).toLowerCase() === key)?.value)))
  return {
    ...basicItem(connector, 'mail', id(message.id)),
    date: new Date(Number(message.internalDate)).toISOString(),
    title: clip(header('subject'), 512) || '(no subject)',
    snippet: snippet(plain(stringValue(message.snippet))),
    from: clip(header('from'), 500),
    to: addressParser(header('to'), { flatten: true })
      .slice(0, 32)
      .map((value) => value.address || value.name),
    unread: Array.isArray(message.labelIds) && message.labelIds.includes('UNREAD'),
    threadId: message.threadId ? id(message.threadId) : undefined,
    sentByMe: Array.isArray(message.labelIds) && message.labelIds.includes('SENT'),
    promotion: Array.isArray(message.labelIds) && message.labelIds.includes('CATEGORY_PROMOTIONS'),
    inInbox:
      Array.isArray(message.labelIds) && message.labelIds.includes('INBOX') && !blockedMail(message.labelIds),
    url: mailUrl(connector.name, id(message.threadId || message.id)),
  }
}

function blockedMail(labels: unknown[]) {
  return ['TRASH', 'SPAM', 'DRAFT'].some((label) => labels.includes(label))
}

const threadFields = 'id,threadId,internalDate,labelIds'
const threadError = 'Gmail could not verify the conversation.'

function threadMessage(value: unknown) {
  check(
    record(value) &&
      !value.error &&
      typeof value.internalDate === 'string' &&
      /^[1-9]\d{0,14}$/.test(value.internalDate) &&
      Array.isArray(value.labelIds) &&
      value.labelIds.every((label) => typeof label === 'string'),
    threadError,
    'provider',
  )
  return {
    data: value,
    key: id(value.id),
    thread: id(value.threadId),
    time: Number(value.internalDate),
    labels: value.labelIds,
  }
}

/** Project only dates, keys and labels during a send check. A watch may also read the same
 * short metadata as Inbox. Reject incomplete conversations instead of reporting false quiet. */
async function readThread(get: Get, anchor: ReturnType<typeof threadMessage>, watch: boolean) {
  const target = new URL('https://gmail.googleapis.com/gmail/v1/users/me/threads/' + anchor.thread)
  target.searchParams.set('format', 'metadata')
  if (watch) for (const name of ['From', 'To', 'Subject']) target.searchParams.append('metadataHeaders', name)
  target.searchParams.set(
    'fields',
    'id,messages(' + threadFields + (watch ? ',snippet,payload(headers)' : '') + ')',
  )
  const data = await readJson(await get(target), watch ? 2 * 1024 * 1024 : 128 * 1024)
  check(
    data.id === anchor.thread &&
      !data.error &&
      !data.nextPageToken &&
      Array.isArray(data.messages) &&
      data.messages.length <= 200,
    threadError,
    'provider',
  )
  const rows = data.messages.map(threadMessage)
  const keys = new Set<string>()
  for (const row of rows) {
    check(!keys.has(row.key) && row.thread === anchor.thread, threadError, 'provider')
    keys.add(row.key)
    if (row.key === anchor.key) {
      check(
        row.time === anchor.time &&
          !blockedMail(row.labels) &&
          row.labels.includes('SENT') === anchor.labels.includes('SENT'),
        threadError,
        'provider',
      )
    }
  }
  check(keys.has(anchor.key), threadError, 'provider')
  return rows
}

async function readMail(connector: Connector, key: string, get: Get, display?: DisplayMail) {
  const data = await readJson(await get(gmailItemURL(key) + '?format=raw'), 8 * 1024 * 1024)
  check(data.id === key && !data.error, threadError, 'provider')
  const item = emailItem(connector, data)
  check(typeof data.raw === 'string' && data.raw, 'The message content is unavailable.', 'missing')
  const raw = Buffer.from(data.raw, 'base64url')
  const eligible =
    raw.length > 0 &&
    raw.toString('base64url') === data.raw.replace(/={1,2}$/, '') &&
    Array.isArray(data.labelIds) &&
    data.labelIds.every((label) => typeof label === 'string') &&
    !blockedMail(data.labelIds) &&
    typeof data.internalDate === 'string' &&
    /^[1-9]\d{0,14}$/.test(data.internalDate)
  return { item: await gmailDetail(item, raw, eligible, display), data }
}

async function replyPayload(
  connector: Connector,
  action: Extract<ConnectorAction, { type: 'send_email' }>,
  key: string | undefined,
  get: Get,
) {
  const reply = action.reply!
  try {
    check(key && canReply(connector, reply.account), disconnectedReply, 'denied')
    // Check the live mailbox with the exact credential used for the POST.
    const profile = await readJson(
      await get('https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress'),
      4096,
    )
    check(
      !profile.error && stringValue(profile.emailAddress).toLowerCase() === reply.account.toLowerCase(),
      disconnectedReply,
      'denied',
    )
    const { item, data } = await readMail(connector, key, get)
    const current = gmailOriginal(item)
    check(
      current &&
        current.threadId === reply.threadId &&
        current.receivedAt === reply.receivedAt &&
        current.revision === reply.revision,
      changedReply,
      'denied',
    )
    const anchor = threadMessage(data)
    const rows = await readThread(get, anchor, false)
    const position = rows.findIndex((row) => row.key === key)
    check(
      !rows.some(
        (row, i) => row.key !== key && !row.labels.includes('DRAFT') && (i > position || row.time >= anchor.time),
      ),
      changedReply,
      'denied',
    )
    return {
      payload: { raw: encodeMessage(connector.name, action, current.headers), threadId: reply.threadId },
      existing: new Set(rows.map((row) => row.key)),
    }
  } catch (error) {
    if (error instanceof ConnectorError && (error.message === changedReply || error.message === disconnectedReply))
      throw new GmailReplyBlocked(error.message, 'denied')
    throw new GmailReplyBlocked(
      'Gmail could not verify this reply. Nothing was sent. ' + unavailableReply,
      'denied',
    )
  }
}

export function gmailItemURL(key: string) {
  return MAIL + '/' + id(key)
}

/** A Gmail label update must match the original message, never a thread or another id. */
export function gmailLabels(data: Data, key: string) {
  const labels = data.labelIds === undefined ? [] : data.labelIds
  check(
    data.id === key &&
      !data.error &&
      typeof data.historyId === 'string' &&
      /^\d{1,24}$/.test(data.historyId) &&
      Array.isArray(labels) &&
      labels.every((label) => typeof label === 'string'),
    'Gmail could not verify the selected message. Refresh Inbox and try again.',
    'provider',
  )
  check(!blockedMail(labels), 'Messages in Trash, Spam or Drafts cannot be changed from Inbox.', 'denied')
  return { historyId: data.historyId, inInbox: labels.includes('INBOX') }
}

/** Recheck a signed, previously incoming message before reading even its
 * snippet. A removed Inbox label, a sent message or an expired item cannot
 * supply context for scheduled preparation. */
async function inboxReference(key: string, search: Search, get: Get): Promise<Data> {
  const url = new URL(gmailItemURL(key))
  url.searchParams.set('format', 'metadata')
  url.searchParams.set('fields', 'id,internalDate,labelIds')
  const mail = await readJson(await get(url), 8192)
  const labels = mail.labelIds ?? []
  check(
    mail.id === key &&
      !mail.error &&
      typeof mail.internalDate === 'string' &&
      /^[1-9]\d{0,14}$/.test(mail.internalDate) &&
      Array.isArray(labels) &&
      labels.every((label) => typeof label === 'string'),
    'Gmail could not recheck an Inbox message.',
    'provider',
  )
  const date = Number(mail.internalDate)
  if (
    !labels.includes('INBOX') ||
    labels.includes('SENT') ||
    blockedMail(labels) ||
    date < search.from! ||
    date >= search.until!
  )
    return {}
  return { messages: [{ id: key }] }
}

async function messages(connector: Connector, search: Search, get: Get): Promise<SearchResult> {
  const { from, until } = bounds(search, 'mail')
  const terms = [
    search.recent ? (search.includeSent ? '{in:inbox in:sent}' : 'in:inbox') : '',
    search.query,
    from === undefined ? '' : 'after:' + (Math.floor(from / 1000) - 1),
    until === undefined ? '' : 'before:' + Math.ceil(until / 1000),
  ]
  const request = new URL(MAIL)
  const limit = Math.min(search.limit, 40)
  request.searchParams.set('maxResults', String(limit))
  request.searchParams.set('q', terms.filter(Boolean).join(' '))
  if (search.mailPage?.cursor) request.searchParams.set('pageToken', search.mailPage.cursor)
  const data = search.mailKey
    ? await inboxReference(search.mailKey, search, get)
    : await readJson(await get(request))
  const items: SourceItem[] = []
  const errors = new Set<string>()
  const page = collection(data.messages)
  if (search.mailPage)
    check(!data.error && page.length <= limit, 'Gmail returned an invalid mail page.', 'provider')
  const { rows, head, stopped } = mailSlice(search, page.slice(0, 40), (entry) => id(entry.id))
  let next: string | undefined
  if (search.mailPage && !stopped && data.nextPageToken !== undefined) {
    check(
      validMailCursor(data.nextPageToken) && data.nextPageToken !== search.mailPage.cursor,
      'Gmail returned an invalid mail cursor.',
      'provider',
    )
    next = data.nextPageToken
  }
  await pool(rows, 4, async (entry) => {
    search.signal?.throwIfAborted()
    try {
      check(search.mailPage?.allowed?.() !== false, 'Background mail access changed.', 'denied')
      const metadata = new URL(MAIL + '/' + id(entry.id))
      metadata.searchParams.set('format', 'metadata')
      for (const name of ['From', 'To', 'Subject']) metadata.searchParams.append('metadataHeaders', name)
      const data = await readJson(await get(metadata))
      if (search.mailPage)
        check(
          !data.error &&
            data.id === entry.id &&
            (data.labelIds === undefined ||
              (Array.isArray(data.labelIds) && data.labelIds.every((v) => typeof v === 'string'))),
          'Gmail could not verify a listed message.',
          'provider',
        )
      if (search.recent && Array.isArray(data.labelIds) && blockedMail(data.labelIds)) return
      const item = emailItem(connector, data)
      if (search.mailKey && item.sentByMe) return
      if ((search.mailPage || search.includeSent) && !item.inInbox && !(search.includeSent && item.sentByMe))
        return
      if (inRange(item, search)) items.push(item)
    } catch (error) {
      search.signal?.throwIfAborted()
      errors.add(describe(error))
    }
  })
  return {
    items,
    errors: [...errors].map((message) => ({ connectorId: connector.id, message: 'Gmail: ' + message })),
    truncated: (!stopped && Boolean(data.nextPageToken)) || page.length > 40,
    ...(search.mailPage && { mailPage: { head, next } }),
  }
}

function eventItem(connector: Connector, event: Data, timeZone: string): SourceItem {
  check(
    event.status !== 'cancelled' && record(event.start) && record(event.end),
    'The event is unavailable.',
    'missing',
  )
  const start = stringValue(event.start.dateTime || event.start.date)
  const end = stringValue(event.end.dateTime || event.end.date)
  const location = clip(compact(stringValue(event.location)), 512)
  const body = plain(stringValue(event.description))
  return {
    ...basicItem(connector, 'event', JSON.stringify([id(event.id), timeZone])),
    date: new Date(instant(start, timeZone)).toISOString(),
    start,
    end,
    allDay: DATE.test(start),
    location,
    attendees: collection(event.attendees)
      .slice(0, 32)
      .map((person) => clip(stringValue(person.email || person.displayName), 256)),
    title: clip(compact(stringValue(event.summary)), 512) || 'Untitled event',
    url: url(event.htmlLink),
    snippet: snippet([location, body].filter(Boolean).join(' · ')),
    body: clip(body, 128 * 1024),
  }
}

async function events(connector: Connector, search: Search, get: Get): Promise<SearchResult> {
  const { from, until } = bounds(search, 'event')
  // A chronological first page starting a year ago can obscure the entire upcoming week.
  const start = !search.query && search.from === undefined && search.until === undefined ? search.now : from!
  const request = new URL(EVENTS)
  request.search = new URLSearchParams({
    timeMin: new Date(start).toISOString(),
    timeMax: new Date(until!).toISOString(),
    timeZone: search.timeZone,
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: String(search.limit),
    ...(search.query ? { q: search.query } : {}),
  }).toString()
  const data = await readJson(await get(request), 4 * 1024 * 1024)
  const items = collection(data.items)
    .filter((item) => item.status !== 'cancelled')
    .map((value) => {
      const item = eventItem(connector, value, search.timeZone)
      delete item.body
      return item
    })
  return { items, errors: [], truncated: Boolean(data.nextPageToken) }
}

function driveItem(connector: Connector, file: Data): SourceItem {
  return {
    ...basicItem(connector, 'file', id(file.id)),
    title: clip(compact(stringValue(file.name)), 512),
    snippet: snippet(stringValue(file.description || file.mimeType)),
    date: new Date(stringValue(file.modifiedTime)).toISOString(),
    url: url(file.webViewLink),
  }
}

async function files(connector: Connector, search: Search, get: Get): Promise<SearchResult> {
  const { from, until } = bounds(search, 'file')
  const conditions = ['trashed = false', "mimeType != 'application/vnd.google-apps.folder'"]
  if (search.query) conditions.push("fullText contains '" + search.query.replace(/['\\]/g, '\\$&') + "'")
  if (from !== undefined) conditions.push("modifiedTime >= '" + new Date(from).toISOString() + "'")
  if (until !== undefined) conditions.push("modifiedTime < '" + new Date(until).toISOString() + "'")
  const request = new URL(FILES)
  request.search = new URLSearchParams({
    q: conditions.join(' and '),
    fields: 'nextPageToken,incompleteSearch,files(' + FIELDS + ')',
    pageSize: String(search.limit),
    orderBy: 'modifiedTime desc',
    spaces: 'drive',
  }).toString()
  const data = await readJson(await get(request), 2 * 1024 * 1024)
  return {
    items: collection(data.files).map((value) => driveItem(connector, value)),
    errors: [],
    truncated: Boolean(data.nextPageToken || data.incompleteSearch),
  }
}

async function fileDetail(connector: Connector, key: string, get: Get, signal?: AbortSignal): Promise<SourceItem> {
  const base = FILES + '/' + id(key)
  const file = await readJson(await get(base + '?fields=' + FIELDS))
  const item = driveItem(connector, file)
  const mime = stringValue(file.mimeType)
  if (
    mime === 'application/pdf' ||
    /^application\/vnd\.openxmlformats-officedocument\.(?:wordprocessingml\.document|presentationml\.presentation|spreadsheetml\.sheet)$/.test(
      mime,
    )
  ) {
    const parser = new SourceParser()
    try {
      const data = await readBytes(await get(base + '?alt=media'), 8 * 1024 * 1024)
      item.body = await parser.read({ type: mime === 'application/pdf' ? 'pdf' : 'office', data }, signal)
      return item
    } finally {
      parser.close()
    }
  }
  const exportAs = EXPORTS.get(mime)
  const content = exportAs
    ? base + '/export?mimeType=' + encodeURIComponent(exportAs)
    : /^(?:text\/|application\/(?:json|xml)$)/.test(mime)
      ? base + '?alt=media'
      : ''
  const body = content ? await readBody(await get(content), 2 * 1024 * 1024) : item.snippet
  item.body = clip(mime === 'text/html' ? plain(body) : body, 128 * 1024)
  return item
}

export class Google {
  readonly auth: GoogleAuth
  constructor(auth: GoogleAuth) {
    this.auth = auth
  }

  #get(connector: Connector, signal?: AbortSignal): Get {
    return async (url) => {
      const send = (token: string) =>
        request(
          url,
          {
            signal: timeout(15_000, signal),
            headers: { Authorization: 'Bearer ' + token },
          },
          'Google',
        )
      const value = await this.auth.accessToken(connector, signal)
      try {
        return await send(value)
      } catch (error) {
        if (error instanceof ConnectorError && error.code === 'unauthorized') {
          return send(await this.auth.accessToken(connector, signal, value))
        }
        throw error
      }
    }
  }

  async search(connector: Connector, search: Search): Promise<SearchResult> {
    const get = this.#get(connector, search.signal)
    const results: SearchResult = { items: [], errors: [], truncated: false }
    const tasks = { mail: messages, event: events, file: files }
    const entries = Object.entries(tasks).filter(
      ([kind]) => (!search.kind || search.kind === kind) && connector.sources.includes(kind as SourceKind),
    )
    if (entries.length) await this.auth.accessToken(connector, search.signal)
    await Promise.all(
      entries.map(async ([name, run]) => {
        try {
          const value = await run(connector, search, get)
          if (value.mailPage) results.mailPage = value.mailPage
          results.items.push(...value.items)
          results.errors.push(...value.errors)
          results.truncated ||= value.truncated
        } catch (error) {
          search.signal?.throwIfAborted()
          results.errors.push({
            connectorId: connector.id,
            message: 'Google ' + name + ' search: ' + describe(error),
          })
        }
      }),
    )
    return results
  }

  async watchThread(
    connector: Connector,
    key: string,
    signal: AbortSignal,
    requireSent = false,
  ): Promise<SearchResult> {
    const get = this.#get(connector, signal)
    const anchor = threadMessage(
      await readJson(await get(gmailItemURL(key) + '?format=metadata&fields=' + threadFields), 4096),
    )
    check(
      anchor.key === key && !blockedMail(anchor.labels) && (!requireSent || anchor.labels.includes('SENT')),
      threadError,
      'provider',
    )
    const rows = await readThread(get, anchor, true)
    const items = rows
      .filter((row) => !blockedMail(row.labels))
      .sort((a, b) => b.time - a.time)
      .map(({ data }) => {
        check(record(data.payload) && Array.isArray(data.payload.headers), threadError, 'provider')
        return emailItem(connector, data)
      })
    return { items, errors: [], truncated: false }
  }

  /** Check for any new activity in one thread. Do not retrieve recipients,
   * headers, a snippet or the body. Gmail does not identify the reason for
   * a new message, so the result makes no claim that a person replied. */
  async threadActivity(connector: Connector, sent: string, signal: AbortSignal) {
    const get = this.#get(connector, signal)
    const fields = 'id,threadId,internalDate,labelIds'
    const failed = 'Gmail could not verify the conversation.'
    const item = await readJson(await get(MAIL + '/' + id(sent) + '?format=metadata&fields=' + fields), 4096)
    check(item.id === sent && Array.isArray(item.labelIds) && item.labelIds.includes('SENT'), failed, 'provider')
    const thread = id(item.threadId)
    const anchor = Number(item.internalDate)
    check(Number.isSafeInteger(anchor) && anchor > 0, failed, 'provider')
    signal.throwIfAborted()
    const url = 'https://gmail.googleapis.com/gmail/v1/users/me/threads/' + thread
    const data = await readJson(await get(url + '?format=metadata&fields=id,messages(' + fields + ')'), 128 * 1024)
    check(data.id === thread && Array.isArray(data.messages) && data.messages.length <= 200, failed, 'provider')
    let present = false
    let changed = false
    const seen = new Set<string>()
    for (const row of data.messages) {
      check(record(row) && row.threadId === thread, failed, 'provider')
      const key = id(row.id)
      check(!seen.has(key), failed, 'provider')
      seen.add(key)
      const time = Number(row.internalDate)
      const labels = row.labelIds ?? []
      check(
        Number.isSafeInteger(time) &&
          time > 0 &&
          Array.isArray(labels) &&
          labels.every((v) => typeof v === 'string'),
        failed,
        'provider',
      )
      if (key === sent) {
        check(
          time === anchor && labels.includes('SENT') && !labels.some((v) => v === 'TRASH' || v === 'SPAM'),
          failed,
          'provider',
        )
        present = true
      } else if (time >= anchor && !labels.includes('DRAFT')) changed = true
    }
    check(present, failed, 'provider')
    return changed
  }

  async detail(
    connector: Connector,
    kind: SourceKind,
    key: string,
    signal?: AbortSignal,
    display?: DisplayMail,
  ): Promise<SourceItem> {
    const get = this.#get(connector, signal)
    if (kind === 'mail') return (await readMail(connector, key, get, display)).item
    if (kind === 'event') {
      const [eventId, timeZone] = JSON.parse(key)
      const target = new URL(EVENTS + '/' + id(eventId))
      target.searchParams.set('timeZone', timeZone)
      return eventItem(connector, await readJson(await get(target)), timeZone)
    }
    if (kind === 'file') return fileDetail(connector, key, get, signal)
    throw new ConnectorError('Unsupported Google item.')
  }

  async inboxMessage(connector: Connector, key: string, signal: AbortSignal) {
    const target = new URL(gmailItemURL(key))
    target.searchParams.set('format', 'metadata')
    for (const name of ['From', 'Subject']) target.searchParams.append('metadataHeaders', name)
    target.searchParams.set('fields', 'id,historyId,labelIds,internalDate,payload(headers)')
    const data = await readJson(await this.#get(connector, signal)(target), 256 * 1024)
    const state = gmailLabels(data, key)
    check(
      typeof data.internalDate === 'string' && /^\d{1,15}$/.test(data.internalDate),
      'Gmail could not verify when this message arrived.',
      'provider',
    )
    const item = emailItem(connector, data)
    return { ...state, title: item.title, from: item.from || '(no sender)', date: item.date }
  }

  async execute(
    connector: Connector,
    action: Extract<ConnectorAction, { type: 'send_email' | 'create_event' }>,
    signal?: AbortSignal,
    send?: { originalKey?: string; beforePost: () => void },
  ): Promise<ActionResult> {
    const token = await this.auth.accessToken(connector, signal).catch((error) => {
      if (action.type === 'send_email' && action.reply) throw new GmailReplyBlocked(disconnectedReply, 'denied')
      throw error
    })
    const post = async (url: string, payload: Data) => {
      const result = await readJson(
        await request(
          url,
          {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: timeout(30_000, signal),
          },
          'Google',
        ),
      )
      check(
        result.id && !result.error,
        'Google did not confirm the action. Check your account before retrying.',
        'provider',
      )
      return result
    }
    if (action.type === 'send_email') {
      const verified = action.reply
        ? await replyPayload(connector, action, send?.originalKey, (url) =>
            request(
              url,
              { signal: timeout(15_000, signal), headers: { Authorization: 'Bearer ' + token } },
              'Gmail',
            ),
          )
        : undefined
      const payload = verified?.payload ?? { raw: encodeMessage(connector.name, action) }
      if (verified && signal?.aborted) throw new GmailReplyBlocked(disconnectedReply, 'denied')
      signal?.throwIfAborted()
      send?.beforePost()
      try {
        const data = await post(MAIL + '/send', payload)
        const messageId = id(data.id)
        if (verified) {
          check(
            data.threadId === verified.payload.threadId && !verified.existing.has(messageId),
            threadError,
            'provider',
          )
        }
        return {
          message: action.reply
            ? 'Gmail accepted the reply in the original conversation for sending.'
            : 'Gmail accepted the message for sending.',
          id: messageId,
          url: mailUrl(connector.name, id(data.threadId || data.id)),
        }
      } catch (error) {
        if (!action.reply) throw error
        throw new ConnectorError(
          'Gmail did not confirm the reply in the original conversation. It may have been sent. Check Sent in Gmail before taking any further action.',
          'provider',
        )
      }
    }
    const time = (value: string) =>
      DATE.test(value)
        ? { date: value }
        : { dateTime: new Date(instant(value, action.timeZone!)).toISOString(), timeZone: action.timeZone }
    const data = await post(EVENTS + (action.attendees?.length ? '?sendUpdates=all' : ''), {
      summary: action.title,
      start: time(action.start),
      end: time(action.end),
      location: action.location,
      description: action.description,
      attendees: action.attendees?.map((email) => ({ email })),
    })
    check(data.status !== 'cancelled', 'Google Calendar did not confirm the event.', 'provider')
    return {
      message: 'Created the event on ' + connector.name + '’s primary calendar.',
      id: id(data.id),
      url: url(data.htmlLink),
    }
  }
}
