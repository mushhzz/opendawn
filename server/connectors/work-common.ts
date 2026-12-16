import type { SearchResult, SlackPosting, SourceItem, WorkChoice, WorkService } from '../../shared/connectors.ts'
import type { Secret, WorkOAuthSecret } from './storage.ts'
import { check, compact, clip, matches, singleLine, stringValue } from './common.ts'
import { inRange, type Search } from './time.ts'

export type WorkSecret<K extends WorkService> = Extract<Secret, { kind: K }>
export interface WorkGrant<K extends WorkService> {
  name: string
  target: string
  secret: WorkSecret<K>
  slackPosting?: SlackPosting
}

/** Issued and consumed only on the server, never accepted in manual connection requests. */
export interface WorkAuthorization {
  token: string
  oauth: WorkOAuthSecret
  account: string
}
export interface WorkPage {
  choices: WorkChoice[]
  next?: (signal: AbortSignal) => Promise<WorkPage>
}
export interface WorkSelection extends WorkAuthorization {
  choice: WorkChoice
}

export function pageCursor(value: unknown): string {
  if (value === null || value === undefined || value === '') return ''
  check(
    typeof value === 'string' && value.length <= 1024 && !/[\p{Cc}\p{Bidi_Control}]/u.test(value),
    'The service returned an invalid page cursor.',
    'provider',
  )
  return value
}

export function tokenFor(value: unknown, pattern: RegExp, label: string): string {
  const token = singleLine(value, 8192, label)
  check(pattern.test(token), 'Enter a valid ' + label + '.')
  return token
}

export function label(value: unknown, max = 160) {
  return clip(compact(stringValue(value)), max)
}

export function timestamp(value: unknown, service: string) {
  const time = Date.parse(stringValue(value))
  check(Number.isFinite(time), service + ' returned an invalid date.', 'provider')
  return new Date(time).toISOString()
}

export function cleanText(value: unknown, max = 16_384) {
  return clip(
    stringValue(value)
      .replace(/[\p{Bidi_Control}\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu, '')
      .trim(),
    max,
  )
}

/** Match free-form terms against the fetched text locally. */
export function collect(result: SearchResult, item: SourceItem, search: Search) {
  if (!inRange(item, search) || !matches(search.query, item) || result.items.some((i) => i.id === item.id)) return
  if (result.items.length >= search.limit) {
    result.truncated = true
    return
  }
  const { body: _body, ...summary } = item
  result.items.push(summary)
}

export function empty(): SearchResult {
  return { items: [], errors: [], truncated: false }
}
