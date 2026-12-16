import { Temporal } from '@js-temporal/polyfill'
import type { Connector, SearchResult, SourceItem, SourceKind } from '../../shared/connectors.ts'
import {
  basicItem,
  check,
  ConnectorError,
  describe,
  plain,
  readJson,
  record,
  request,
  snippet,
  stringValue,
  timeout,
} from './common.ts'
import { MicrosoftAuth } from './microsoft-auth.ts'
import { validMailbox } from './mail.ts'
import { bounds, DAY, instant, type Search } from './time.ts'
import { cleanText, collect, empty, label, timestamp } from './work-common.ts'

const graph = 'https://graph.microsoft.com/v1.0/me/'
const fields = {
  mail: 'id,subject,from,toRecipients,receivedDateTime,isRead,bodyPreview,webLink',
  event: 'id,subject,start,end,isAllDay,isCancelled,organizer,attendees,location,bodyPreview,webLink',
}
type Kind = keyof typeof fields

function kind(value: SourceKind): value is Kind {
  return value === 'mail' || value === 'event'
}
function key(value: unknown) {
  check(
    typeof value === 'string' && /^[a-zA-Z0-9+/_=-]{1,2048}$/.test(value),
    'Invalid Outlook item reference.',
    'provider',
  )
  return value
}

function link(value: unknown) {
  if (typeof value !== 'string' || value.length > 4096) return
  const url = URL.parse(value)
  if (
    !url ||
    url.origin !== 'https://' + url.hostname ||
    !['outlook.office.com', 'outlook.office365.com', 'outlook.live.com', 'outlook.cloud.microsoft'].includes(
      url.hostname,
    ) ||
    url.username ||
    url.password ||
    !/^\/(?:owa|mail|calendar)(?:\/|$)/i.test(url.pathname)
  )
    return
  return url.href
}

function address(person: unknown): string | undefined {
  if (!record(person) || !record(person.emailAddress)) return
  try {
    return validMailbox(person.emailAddress.address)
  } catch {
    return undefined
  }
}

function recipients(people: unknown) {
  return Array.isArray(people)
    ? people
        .slice(0, 32)
        .map(address)
        .filter((s): s is string => !!s)
    : []
}

/** Graph normally returns UTC wall times without a Z. Never interpret them as the host's local time. */
function eventTime(input: unknown, allDay: boolean, zone: string): string {
  check(
    record(input) && typeof input.dateTime === 'string' && /^(?:UTC|Etc\/UTC)$/i.test(stringValue(input.timeZone)),
    'Outlook returned an unsupported event time zone.',
    'provider',
  )
  const raw = input.dateTime
  check(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z?$/i.test(raw),
    'Outlook returned an invalid event time.',
    'provider',
  )
  const iso = raw.replace(/z$/i, '') + 'Z'
  const time = instant(iso, 'UTC')
  if (allDay) {
    if (/T00:00:00(?:\.0+)?Z$/.test(iso)) return raw.slice(0, 10)
    return Temporal.Instant.fromEpochMilliseconds(time).toZonedDateTimeISO(zone).toPlainDate().toString()
  }
  return new Date(time).toISOString()
}

function source(connector: Connector, service: Kind, data: unknown, zone: string): SourceItem | undefined {
  check(record(data), 'Outlook returned an invalid record.', 'provider')
  const id = key(data.id)
  const content = record(data.body) ? stringValue(data.body.content) : ''
  const body = content
    ? cleanText(
        stringValue((data.body as Record<string, unknown>).contentType).toLowerCase() === 'html'
          ? plain(content)
          : content,
      )
    : undefined
  const text = snippet(stringValue(data.bodyPreview) || body || '')
  const common = {
    ...basicItem(connector, service, id),
    title: label(data.subject, 300) || '(no subject)',
    snippet: text,
    url: link(data.webLink),
    body,
  }
  if (service === 'mail') {
    return {
      ...common,
      from: address(data.from),
      to: recipients(data.toRecipients),
      unread: data.isRead === false,
      date: timestamp(data.receivedDateTime, 'Outlook'),
    }
  }
  if (data.isCancelled === true) return
  const allDay = data.isAllDay === true
  const start = eventTime(data.start, allDay, zone)
  const end = eventTime(data.end, allDay, zone)
  const date = instant(start, zone)
  check(instant(end, zone) >= date, 'Outlook returned an invalid event duration.', 'provider')
  return {
    ...common,
    start,
    end,
    allDay,
    date: new Date(date).toISOString(),
    location: record(data.location) ? label(data.location.displayName, 200) || undefined : undefined,
    from: address(data.organizer),
    attendees: recipients(data.attendees),
  }
}

export class Microsoft {
  readonly auth: MicrosoftAuth
  constructor(auth: MicrosoftAuth) {
    this.auth = auth
  }

  async #get(connector: Connector, path: string, params: URLSearchParams, signal?: AbortSignal) {
    const url = graph + path + '?' + params
    const get = async (token: string) => {
      signal?.throwIfAborted()
      const response = await request(
        url,
        {
          headers: {
            Authorization: 'Bearer ' + token,
            Prefer: 'IdType="ImmutableId", outlook.body-content-type="text", outlook.timezone="UTC"',
          },
          signal: timeout(15_000, signal),
        },
        'Microsoft Graph',
      )
      return readJson(response, 3 * 1024 * 1024)
    }
    const current = await this.auth.token(connector, signal)
    try {
      return await get(current)
    } catch (error) {
      if (error instanceof ConnectorError && error.code === 'unauthorized')
        return get(await this.auth.token(connector, signal, current))
      throw error
    }
  }

  async #list(connector: Connector, service: Kind, search: Search): Promise<SearchResult> {
    const params = new URLSearchParams({ $select: fields[service], $top: '80' })
    const { from, until } = bounds(search, service)
    if (service === 'mail') {
      params.set('$orderby', 'receivedDateTime desc')
      const filter = [
        from !== undefined && 'receivedDateTime ge ' + new Date(from).toISOString(),
        until !== undefined && 'receivedDateTime lt ' + new Date(until).toISOString(),
      ].filter(Boolean)
      if (filter.length) params.set('$filter', filter.join(' and '))
    } else {
      const recent = !search.recent && search.from === undefined && search.until === undefined
      params.set('startDateTime', new Date(recent ? search.now - 14 * DAY : from!).toISOString())
      params.set('endDateTime', new Date(recent ? search.now + 45 * DAY : until!).toISOString())
    }
    const path = service === 'mail' ? 'mailFolders/inbox/messages' : 'calendar/calendarView'
    const data = await this.#get(connector, path, params, search.signal)
    const result = empty()
    check(Array.isArray(data.value) && data.value.length <= 80, 'Outlook returned an invalid list.', 'provider')
    // Never use provider-supplied continuation URLs. A partial result is visible in the UI.
    result.truncated = Boolean(data['@odata.nextLink'])
    for (const row of data.value) {
      const item = source(connector, service, row, search.timeZone)
      if (item) collect(result, item, search)
    }
    return result
  }

  async search(connector: Connector, search: Search) {
    const result = empty()
    for (const service of connector.sources) {
      if (!kind(service) || (search.kind && service !== search.kind)) continue
      try {
        const found = await this.#list(connector, service, search)
        result.items.push(...found.items)
        result.truncated ||= found.truncated
      } catch (error) {
        search.signal?.throwIfAborted()
        result.errors.push({
          connectorId: connector.id,
          message: 'Outlook ' + (service === 'mail' ? 'mail' : 'calendar') + ' search: ' + describe(error),
        })
      }
    }
    return result
  }

  async detail(
    connector: Connector,
    service: SourceKind,
    id: string,
    signal: AbortSignal,
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  ) {
    check(kind(service) && connector.sources.includes(service), 'This Outlook source is disconnected.', 'denied')
    const path =
      (service === 'mail' ? 'mailFolders/inbox/messages/' : 'calendar/events/') + encodeURIComponent(key(id))
    const params = new URLSearchParams({ $select: fields[service] + ',body' })
    const item = source(connector, service, await this.#get(connector, path, params, signal), zone)
    check(item?.id === id, 'This Outlook item is no longer available. Refresh sources.', 'missing')
    return item
  }
}
