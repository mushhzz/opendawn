import type { Connector, SearchResult, SourceItem, WorkInput } from '../../shared/connectors.ts'
import {
  basicItem,
  check,
  ConnectorError,
  readJson,
  record,
  request,
  singleLine,
  snippet,
  stringValue,
} from './common.ts'
import { bounds, type Search } from './time.ts'
import { cleanText, collect, empty, label, tokenFor, type WorkGrant, type WorkSecret } from './work-common.ts'

type Slack = WorkSecret<'slack'>
const timestampPattern = /^\d{1,12}\.\d{6}$/
const channelPattern = /^[CG][A-Z0-9]{5,24}$/
async function call(
  token: string,
  method: 'auth.test' | 'conversations.info' | 'conversations.history',
  params: Record<string, string>,
  signal?: AbortSignal,
) {
  const url = new URL('https://slack.com/api/' + method)
  if (method !== 'auth.test') url.search = new URLSearchParams(params).toString()
  const response = await request(
    url,
    { method: method === 'auth.test' ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token }, signal },
    'Slack',
  )
  const payload = await readJson(response, 3 * 1024 * 1024)
  if (payload.ok !== true) {
    switch (payload.error) {
      case 'not_in_channel':
      case 'channel_not_found':
      case 'no_permission':
        throw new ConnectorError('Invite the Slack app to this channel and check the channel ID.', 'denied')
      case 'missing_scope':
        throw new ConnectorError(
          'Grant the Slack app read and history scopes for this channel type, then reinstall it.',
          'denied',
        )
      case 'ratelimited':
        throw new ConnectorError('Slack reached its request limit. Try again later.', 'provider')
      case 'not_authed':
      case 'token_revoked':
      case 'token_expired':
      case 'invalid_auth':
        throw new ConnectorError('Slack rejected the bot token. Reconnect with a current token.', 'unauthorized')
      default:
        throw new ConnectorError('Slack could not read this channel. Check app permissions and retry.', 'provider')
    }
  }
  return payload
}

async function history(secret: Slack, params: Record<string, string>, signal?: AbortSignal) {
  const data = await call(secret.token, 'conversations.history', { channel: secret.channel, ...params }, signal)
  check(
    Array.isArray(data.messages) && data.messages.length <= Number(params.limit),
    'Slack returned an invalid message list.',
    'provider',
  )
  const cursor = record(data.response_metadata) ? stringValue(data.response_metadata.next_cursor) : ''
  check(cursor.length <= 1024, 'Slack returned an invalid page cursor.', 'provider')
  return {
    messages: data.messages as unknown[],
    cursor,
    more: data.has_more === true || !!cursor,
    limited: data.is_limited === true,
  }
}

export async function slackGrant(input: WorkInput, signal: AbortSignal): Promise<WorkGrant<'slack'>> {
  const channel = singleLine(input.target, 40, 'Slack channel ID').toUpperCase()
  check(channelPattern.test(channel), 'Enter the channel ID from Slack’s channel details, starting with C or G.')
  const token = tokenFor(input.token, /^xoxb-[a-zA-Z0-9-]{12,}$/, 'Slack bot token')
  const identity = await call(token, 'auth.test', {}, signal)
  const domain = stringValue(identity.url).match(
    /^https:\/\/([a-z0-9][a-z0-9-]{0,61}[a-z0-9])\.slack\.com\/?$/i,
  )?.[1]
  check(
    domain && /^B[A-Z0-9]+$/.test(stringValue(identity.bot_id)),
    'Use a bot token from a Slack workspace with a standard slack.com address.',
    'denied',
  )
  const metadata = await call(token, 'conversations.info', { channel }, signal)
  const row = metadata.channel
  check(
    record(row) &&
      row.id === channel &&
      (row.is_channel === true || row.is_group === true) &&
      !row.is_im &&
      !row.is_mpim,
    'Choose a public or private Slack channel. Direct messages are excluded.',
    'denied',
  )
  check(row.is_member === true, 'Invite the Slack app to this channel before connecting it.', 'denied')
  const name = label(row.name, 90)
  check(name, 'Slack could not identify this channel.', 'provider')
  const secret: Slack = { kind: 'slack', token, channel, origin: 'https://' + domain.toLowerCase() + '.slack.com' }
  await history(secret, { limit: '1' }, signal)
  return { name: 'Slack · ' + domain + ' / #' + name, target: channel, secret }
}

/** Slack markup is read as text. Never load links, attachments or file previews. */
function messageText(raw: unknown) {
  return cleanText(raw)
    .replace(/<@([A-Z0-9]+)(?:\|[^>]{0,120})?>/g, '@$1')
    .replace(/<#[A-Z0-9]+\|([^>]{1,100})>/g, '#$1')
    .replace(/<!(here|channel|everyone)>/g, '@$1')
    .replace(/<https?:\/\/[^>|]{1,2048}\|([^>]{1,300})>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function message(connector: Connector, secret: Slack, row: unknown): SourceItem | undefined {
  if (
    !record(row) ||
    row.type !== 'message' ||
    row.hidden === true ||
    ['message_deleted', 'message_changed', 'tombstone'].includes(stringValue(row.subtype))
  )
    return
  const ts = stringValue(row.ts)
  const text = messageText(row.text)
  if (!timestampPattern.test(ts) || !text) return
  const from = label(row.user, 64) || label(row.bot_id, 64) || undefined
  const date = new Date(Number(ts.split('.')[0]) * 1000 + Number(ts.split('.')[1].slice(0, 3))).toISOString()
  return {
    ...basicItem(connector, 'chat', ts),
    title: label(text, 96),
    ...(from && { from }),
    date,
    snippet: snippet(text),
    body: text,
    url: secret.origin + '/archives/' + secret.channel + '/p' + ts.replace('.', ''),
  }
}

export async function slackSearch(connector: Connector, secret: Slack, search: Search): Promise<SearchResult> {
  const { from, until } = bounds(search, 'chat')
  const params: Record<string, string> = { limit: '50', inclusive: 'true' }
  if (from !== undefined) params.oldest = (Math.max(from, 0) / 1000).toFixed(6)
  if (until !== undefined) params.latest = (Math.max(until, 0) / 1000).toFixed(6)
  const result = empty()
  for (let page = 0; page < 2; page++) {
    const data = await history(secret, params, search.signal)
    result.truncated ||= data.limited
    for (const row of data.messages) {
      const item = message(connector, secret, row)
      if (item) collect(result, item, search)
    }
    if (!data.more) break
    if (
      page === 1 ||
      result.items.length >= search.limit ||
      !data.cursor ||
      data.messages.length < Number(params.limit)
    ) {
      result.truncated = true
      break
    }
    params.cursor = data.cursor
  }
  return result
}

export async function slackDetail(connector: Connector, secret: Slack, key: string, signal: AbortSignal) {
  check(timestampPattern.test(key), 'Invalid Slack message reference.')
  const data = await history(secret, { limit: '1', latest: key, inclusive: 'true' }, signal)
  const item = message(connector, secret, data.messages[0])
  check(item?.id === key, 'This Slack message is no longer available. Refresh sources.', 'missing')
  return item
}
