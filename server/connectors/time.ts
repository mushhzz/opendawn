import { createHash } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import type { MailBoundary, SearchOptions, SourceItem } from '../../shared/connectors.ts'
import { check, ConnectorError } from './common.ts'

export const DAY = 86_400_000
export const DATE = /^\d{4}-\d{2}-\d{2}$/
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i
const DEFAULT_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone

export function zone(value: unknown = DEFAULT_ZONE): string {
  check(typeof value === 'string' && value.length <= 100, 'Choose an IANA time zone.')
  try {
    const actual = new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone
    check(actual && !/^[+-]/.test(actual), 'Choose an IANA time zone.')
    return actual
  } catch {
    throw new ConnectorError('Choose an IANA time zone, such as Australia/Melbourne.')
  }
}

/** Strict, real ISO dates and explicit offsets. Machine time zones never leak into date-only bounds. */
export function instant(value: unknown, timeZone: string): number {
  check(typeof value === 'string', 'Enter an ISO date or timestamp.')
  try {
    if (DATE.test(value)) return Temporal.PlainDate.from(value).toZonedDateTime(timeZone).epochMilliseconds
    if (STAMP.test(value)) return Temporal.Instant.from(value).epochMilliseconds
  } catch {
    /* handled below */
  }
  throw new ConnectorError('Use a real date (YYYY-MM-DD) or an ISO timestamp with a time zone offset.')
}

export interface Search {
  includeSent?: boolean
  mailPage?: SearchOptions['mailPage']
  /** Set by the connector engine after verifying a signed reference. */
  mailKey?: string
  background?: boolean
  provider?: SearchOptions['provider']
  hubspotType?: SearchOptions['hubspotType']
  query: string
  kind?: SourceItem['kind']
  connectorId?: string
  from?: number
  until?: number
  timeZone: string
  limit: number
  recent: boolean
  now: number
  signal?: AbortSignal
}

export function searchOptions(query: string, options: SearchOptions, recent: boolean): Search {
  check(typeof query === 'string' && query.length <= 500, 'Search for up to 500 characters.')
  const { connectorId, kind, limit = 24, signal } = options
  check(
    !kind || ['event', 'mail', 'file', 'tool', 'reminder', 'issue', 'chat', 'page', 'record'].includes(kind),
    'Unknown source type.',
  )
  check(Number.isInteger(limit) && limit >= 1 && limit <= 100, 'Choose a limit from 1 to 100.')
  signal?.throwIfAborted()
  const timeZone = zone(options.timeZone)
  const from = options.from === undefined ? undefined : instant(options.from, timeZone)
  const until = options.until === undefined ? undefined : instant(options.until, timeZone)
  check(from === undefined || until === undefined || from < until, 'End must be after the start.')
  const page = options.mailPage
  if (page)
    check(
      recent &&
        options.background &&
        kind === 'mail' &&
        connectorId &&
        from !== undefined &&
        until !== undefined &&
        (page.cursor === undefined || validMailCursor(page.cursor)) &&
        (page.stop === undefined || validMailBoundary(page.stop)) &&
        (page.recheck === undefined ||
          (typeof page.recheck === 'string' &&
            page.recheck &&
            !page.cursor &&
            !page.stop &&
            !options.includeSent &&
            limit === 1)) &&
        Number.isInteger(page.keep) &&
        page.keep >= 0 &&
        page.keep <= limit,
      'Invalid background mail page.',
    )
  return {
    query: query.trim(),
    connectorId,
    kind,
    limit,
    from,
    until,
    recent,
    timeZone,
    now: Date.now(),
    signal,
    background: options.background,
    mailPage: page,
    includeSent: Boolean(options.includeSent && recent && options.background && kind === 'mail'),
    provider: options.provider,
    hubspotType: options.hubspotType,
  }
}

/** Provider cursors are opaque parameters. Never follow provider-supplied URLs. */
export function validMailCursor(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_+./=~-]{1,2048}$/.test(value)
}

export function validMailBoundary(marker: MailBoundary) {
  return (
    /^[a-f0-9]{64}$/.test(marker.first) &&
    /^[a-f0-9]{64}$/.test(marker.fingerprint) &&
    Number.isInteger(marker.limit) &&
    marker.limit > 0 &&
    marker.limit <= 100
  )
}

/** Stop before fetching unchanged metadata. Keep a small amount of context
 * when there is a new reply, or the caller needs to refresh an open task. */
export function mailSlice<T>(search: Search, records: T[], key: (row: T) => string) {
  const page = search.mailPage
  if (!page) return { rows: records, stopped: false }
  const hashes = records.map((row) => createHash('sha256').update(key(row)).digest('hex'))
  const head: MailBoundary | undefined = hashes.length
    ? {
        first: hashes[0],
        fingerprint: createHash('sha256').update(hashes.join('')).digest('hex'),
        limit: search.limit,
      }
    : undefined
  let match = page.stop ? hashes.indexOf(page.stop.first) : -1
  // A new message can be inserted below the first row, including when
  // timestamps tie. Resume the scan if a comparable page has shifted.
  if (match === 0 && page.stop?.limit === search.limit && page.stop.fingerprint !== head?.fingerprint) match = -1
  const end = match < 0 ? records.length : Math.max(page.keep, match + (match > 0 ? 2 : 0))
  return { rows: records.slice(0, end), stopped: match >= 0, head }
}

export function bounds(search: Search, kind: SourceItem['kind']): { from?: number; until?: number } {
  const { now, recent, from, until } = search
  if (kind === 'event') {
    // Prevent unbounded expansion of recurring events. Explicit bounds take priority.
    const start = from ?? (until === undefined ? now - (recent ? 0 : 365 * DAY) : until - (recent ? 7 : 730) * DAY)
    return { from: start, until: until ?? start + (recent ? 7 : 730) * DAY }
  }
  if (kind === 'tool' || kind === 'reminder' || !recent) return { from, until }
  return { from: from ?? (until ?? now) - 14 * DAY, until: until ?? now + 1 }
}

export function inRange(item: SourceItem, search: Search): boolean {
  if (search.kind && item.kind !== search.kind) return false
  // Search individual local events without a date window. Expansion has a separate bound on the iterator.
  const { from, until } = item.kind === 'event' && !search.recent ? search : bounds(search, item.kind)
  const start = Date.parse(item.date)
  if (!Number.isFinite(start)) return false
  const end = item.end ? instant(item.end, search.timeZone) : start
  return (
    (from === undefined || (end > start ? end > from : start >= from)) && (until === undefined || start < until)
  )
}

export function order(a: SourceItem, b: SourceItem, now: number): number {
  if (a.kind === 'reminder' && b.kind === 'reminder') {
    if (!!a.due !== !!b.due) return a.due ? -1 : 1
    if (a.due && b.due) return Date.parse(a.date) - Date.parse(b.date) || a.id.localeCompare(b.id)
  }
  if (a.kind === 'event' && b.kind === 'event') {
    const pa = Date.parse(a.date)
    const pb = Date.parse(b.date)
    // Future meetings first, then most recent past events.
    if (pa >= now !== pb >= now) return pa >= now ? -1 : 1
    return (pa >= now ? pa - pb : pb - pa) || a.id.localeCompare(b.id)
  }
  return Date.parse(b.date) - Date.parse(a.date) || a.id.localeCompare(b.id)
}
