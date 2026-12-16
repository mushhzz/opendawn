import type { Connector, SearchResult, SourceItem, WorkInput } from '../../shared/connectors.ts'
import { basicItem, check, readJson, record, request, singleLine, stringValue } from './common.ts'
import { DAY, instant, type Search } from './time.ts'
import {
  collect,
  empty,
  label,
  tokenFor,
  type WorkAuthorization,
  type WorkGrant,
  type WorkPage,
  type WorkSecret,
  type WorkSelection,
} from './work-common.ts'

type Calendly = WorkSecret<'calendly'>
const origin = 'https://api.calendly.com'
const meetingPage = 'https://calendly.com/app/scheduled_events/user/me'
const userUri = /^https:\/\/api\.calendly\.com\/users\/[a-zA-Z0-9_-]{8,80}$/
const eventUri = /^https:\/\/api\.calendly\.com\/scheduled_events\/([a-zA-Z0-9_-]{8,80})$/
const eventCount = 100

async function get(token: string, path: string, signal?: AbortSignal) {
  return readJson(
    await request(origin + path, { headers: { Authorization: 'Bearer ' + token }, signal }, 'Calendly'),
    2 * 1024 * 1024,
  )
}

async function account(
  { token, email, user }: Pick<Calendly, 'token'> & Partial<Pick<Calendly, 'user' | 'email'>>,
  signal?: AbortSignal,
) {
  const { resource } = await get(token, '/users/me', signal)
  check(
    record(resource) &&
      typeof resource.uri === 'string' &&
      userUri.test(resource.uri) &&
      (!user || user === resource.uri) &&
      (!email || stringValue(resource.email).toLowerCase() === email),
    'The signed-in Calendly account does not match. Check your account email and token.',
    'denied',
  )
  return { user: resource.uri, name: label(resource.name, 90), email: stringValue(resource.email).toLowerCase() }
}

export async function calendlyChoices(session: WorkAuthorization, signal: AbortSignal): Promise<WorkPage> {
  const profile = await account({ token: session.token, user: session.oauth.subject }, signal)
  const email = accountEmail(profile.email)
  return { choices: [{ id: email, label: email }] }
}

/** Always filter by the verified current user. Do not follow returned pagination or resource links. */
async function scheduled(secret: Calendly, from: number, until: number, count: number, signal?: AbortSignal) {
  const params = new URLSearchParams({
    user: secret.user,
    status: 'active',
    sort: 'start_time:asc',
    count: String(count),
    // Calendly documents an exclusive lower bound. Recheck both edges locally.
    min_start_time: new Date(from - 1).toISOString(),
    max_start_time: new Date(until).toISOString(),
  })
  const { collection, pagination } = await get(secret.token, '/scheduled_events?' + params, signal)
  check(
    Array.isArray(collection) && collection.length <= count && record(pagination),
    'Calendly returned an invalid event list.',
    'provider',
  )
  return { collection, more: !!(pagination.next_page || pagination.next_page_token) }
}

function accountEmail(value: string) {
  const email = singleLine(value, 254, 'Calendly account email').toLowerCase()
  check(/^[^\s@/<>:]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email), 'Enter the email you use to sign in to Calendly.')
  return email
}

export async function calendlyGrant(
  input: WorkInput,
  signal: AbortSignal,
  selection?: WorkSelection,
): Promise<WorkGrant<'calendly'>> {
  const email = accountEmail(input.target)
  const token =
    selection?.token ??
    tokenFor(
      input.token,
      /^(?!(?:github_pat_|gh[pousr]_|xox[a-z]-|ntn_|secret_|pat-[a-z]{2}\d{1,2}-|sk-))[A-Za-z0-9._~+/-]{24,}={0,2}$/,
      'Calendly personal access token',
    )
  const { user, name } = await account({ token, email, user: selection?.oauth.subject }, signal)
  const secret: Calendly = { kind: 'calendly', user, email, token }
  // Probe the separate scheduled_events:read grant with a single, short window.
  const now = Date.now()
  await scheduled(secret, now, now + 60_000, 1, signal)
  return { name: 'Calendly · ' + (name || 'My bookings'), target: email, secret }
}

function event(connector: Connector, secret: Calendly, data: unknown): SourceItem {
  const invalid = 'Calendly returned an invalid scheduled event.'
  check(record(data), invalid, 'provider')
  const id = eventUri.exec(stringValue(data.uri))?.[1]
  check(id && label(data.name), invalid, 'provider')
  check(data.status === 'active', 'This Calendly booking is no longer active.', 'missing')
  check(
    Array.isArray(data.event_memberships) &&
      data.event_memberships.some((m) => record(m) && m.user === secret.user),
    'The connected Calendly user is no longer a host of this booking.',
    'denied',
  )
  check(
    typeof data.start_time === 'string' &&
      typeof data.end_time === 'string' &&
      data.start_time.endsWith('Z') &&
      data.end_time.endsWith('Z'),
    invalid,
    'provider',
  )
  const from = instant(data.start_time, 'UTC')
  const until = instant(data.end_time, 'UTC')
  check(until > from, invalid, 'provider')
  const start = new Date(from).toISOString()
  const count = record(data.invitees_counter) ? data.invitees_counter.active : undefined
  const parts = ['Active booking', Math.ceil((until - from) / 60_000) + ' min']
  if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0)
    parts.push(count + (count === 1 ? ' invitee' : ' invitees'))
  const description = parts.join(' · ')
  return {
    ...basicItem(connector, 'event', id),
    title: label(data.name),
    date: start,
    start,
    end: new Date(until).toISOString(),
    allDay: false,
    list: 'Calendly',
    snippet: description,
    body: description,
    // Event URIs are authenticated API endpoints. The public UI exposes a host's Meetings page.
    url: meetingPage,
  }
}

export async function calendlySearch(
  connector: Connector,
  secret: Calendly,
  search: Search,
): Promise<SearchResult> {
  await account(secret, search.signal)
  const result = empty()
  const window = (search.recent ? 7 : 90) * DAY
  const from = search.from ?? (search.until === undefined ? search.now : search.until - window)
  const until = Math.min(search.until ?? from + window, from + 366 * DAY)
  const { collection, more } = await scheduled(secret, from, until, eventCount, search.signal)
  result.truncated = more || (search.until !== undefined && until < search.until)
  for (const data of collection) {
    if (record(data) && data.status === 'canceled') continue
    const item = event(connector, secret, data)
    const time = Date.parse(item.date)
    if (time >= from && time < until) collect(result, item, search)
  }
  return result
}

export async function calendlyDetail(connector: Connector, secret: Calendly, key: string, signal: AbortSignal) {
  check(/^[a-zA-Z0-9_-]{8,80}$/.test(key), 'Invalid Calendly booking reference.')
  await account(secret, signal)
  const { resource } = await get(secret.token, '/scheduled_events/' + key, signal)
  const item = event(connector, secret, resource)
  check(item.id === key, 'The original Calendly booking is no longer available.', 'missing')
  return item
}
