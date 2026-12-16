import type {
  ActionResult,
  Connector,
  SearchResult,
  SlackPosting,
  SourceItem,
  WorkInput,
} from '../../shared/connectors.ts'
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
import {
  cleanText,
  collect,
  empty,
  label,
  pageCursor,
  tokenFor,
  type WorkAuthorization,
  type WorkGrant,
  type WorkPage,
  type WorkSecret,
  type WorkSelection,
} from './work-common.ts'

type Slack = WorkSecret<'slack'>
const timestampPattern = /^\d{1,12}\.\d{6}$/
const channelPattern = /^[CG][A-Z0-9]{5,24}$/
async function call(
  token: string,
  method: 'auth.test' | 'users.conversations' | 'conversations.info' | 'conversations.history',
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
        throw new ConnectorError(
          'Check your Slack channel membership or invite your bot to the channel.',
          'denied',
        )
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
        throw new ConnectorError('Slack rejected this connection. Reconnect Slack.', 'unauthorized')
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

function workspaceDomain(url: unknown) {
  return stringValue(url).match(/^https:\/\/([a-z0-9][a-z0-9-]{0,61}[a-z0-9])\.slack\.com\/?$/i)?.[1]
}

/** A desktop PKCE installation grants user scopes. Manual connections remain bot-only. */
export async function slackProfile(token: string, signal: AbortSignal) {
  const identity = await call(token, 'auth.test', {}, signal)
  const domain = workspaceDomain(identity.url)
  const team = stringValue(identity.team_id)
  const user = stringValue(identity.user_id)
  check(
    domain && /^T[A-Z0-9]+$/.test(team) && /^[UW][A-Z0-9]+$/.test(user) && !identity.bot_id,
    'Slack did not return a user in a standard workspace. Check the desktop app registration.',
    'denied',
  )
  return { subject: team + ':' + user, account: domain + '.slack.com · ' + (label(identity.user, 80) || user) }
}

function isChannel(row: unknown): row is Record<string, unknown> {
  return (
    record(row) &&
    channelPattern.test(stringValue(row.id)) &&
    (row.is_channel === true || row.is_group === true) &&
    !row.is_im &&
    !row.is_mpim
  )
}

/** Unlike conversations.list this endpoint only lists the signed-in user's memberships. */
export async function slackChoices(
  session: Pick<WorkAuthorization, 'token' | 'oauth'>,
  signal: AbortSignal,
  cursor = '',
): Promise<WorkPage> {
  const privateChannel = session.oauth.access === 'private'
  const data = await call(
    session.token,
    'users.conversations',
    {
      types: privateChannel ? 'private_channel' : 'public_channel',
      exclude_archived: 'true',
      limit: '100',
      ...(cursor && { cursor }),
    },
    signal,
  )
  check(
    Array.isArray(data.channels) && data.channels.length <= 100,
    'Slack returned an invalid channel list.',
    'provider',
  )
  const choices = data.channels.flatMap((row) => {
    if (!isChannel(row) || row.is_archived || row.is_member === false || row.is_private !== privateChannel)
      return []
    const name = label(row.name, 90)
    return name ? [{ id: stringValue(row.id), label: '#' + name }] : []
  })
  const next = record(data.response_metadata) ? pageCursor(data.response_metadata.next_cursor) : ''
  return { choices, next: next ? (s) => slackChoices(session, s, next) : undefined }
}

async function channelInfo(token: string, channel: string, signal?: AbortSignal) {
  const metadata = await call(token, 'conversations.info', { channel }, signal)
  const row = metadata.channel
  check(
    isChannel(row) && row.id === channel,
    'Choose a public or private Slack channel. Direct messages are excluded.',
    'denied',
  )
  return row
}

async function verifyAccess(
  row: Record<string, unknown>,
  token: string,
  oauth: NonNullable<Slack['oauth']>,
  signal = AbortSignal.timeout(15_000),
) {
  check(
    !row.is_archived && row.is_member !== false && row.is_private === (oauth.access === 'private'),
    'Slack channel membership or visibility changed. Select the channel again.',
    'denied',
  )
  if (row.is_member === true) return
  // A Slack user may still have permission to read a public channel after leaving it.
  // If conversations.info omits membership, verify it using the same bounded list as the picker.
  let page = await slackChoices({ oauth, token }, signal)
  for (let i = 0; i < 20; i++) {
    if (page.choices.some((choice) => choice.id === row.id)) return
    if (!page.next || i === 19) break
    page = await page.next(signal)
  }
  throw new ConnectorError(
    'Could not verify your Slack channel membership. Check the channel and reconnect.',
    'denied',
  )
}

// Keep Slack Connect workspace IDs inside the encrypted credential. A channel can remain
// marked "shared" while the participating workspaces change.
function sharedTeams(row: Record<string, unknown>) {
  const ids = row.shared_team_ids
  if (ids === undefined) return
  check(
    Array.isArray(ids) && ids.length <= 1000 && ids.every((id) => /^T[A-Z0-9]{1,32}$/.test(stringValue(id))),
    'Slack could not verify the workspaces sharing this channel.',
    'denied',
  )
  return [...new Set(ids)].sort().join(',')
}

function postingDetails(sender: string, row: Record<string, unknown>): SlackPosting {
  return {
    sender,
    channel: '#' + label(row.name, 90),
    visibility: row.is_private ? 'Private' : 'Public',
    shared: !!(
      row.is_ext_shared ||
      row.is_shared ||
      row.is_org_shared ||
      (Array.isArray(row.shared_team_ids) && row.shared_team_ids.length > 1)
    ),
  }
}

export async function slackGrant(
  input: WorkInput,
  signal: AbortSignal,
  selection?: WorkSelection,
): Promise<WorkGrant<'slack'>> {
  const channel = singleLine(input.target, 40, 'Slack channel ID').toUpperCase()
  check(channelPattern.test(channel), 'Enter the channel ID from Slack’s channel details, starting with C or G.')
  const token = selection?.token ?? tokenFor(input.token, /^xoxb-[a-zA-Z0-9-]{12,}$/, 'Slack bot token')
  const identity = await call(token, 'auth.test', {}, signal)
  const domain = workspaceDomain(identity.url)
  check(
    domain &&
      (selection
        ? selection.oauth.subject === identity.team_id + ':' + identity.user_id && !identity.bot_id
        : /^B[A-Z0-9]+$/.test(stringValue(identity.bot_id))),
    'Check the Slack account and use a workspace with a standard slack.com address.',
    'denied',
  )
  const row = await channelInfo(token, channel, signal)
  if (selection) await verifyAccess(row, token, selection.oauth, signal)
  else check(row.is_member === true, 'Invite the Slack app to this channel before connecting it.', 'denied')
  const name = label(row.name, 90)
  check(name, 'Slack could not identify this channel.', 'provider')
  check(
    !selection || selection.choice.label === '#' + name,
    'The channel name changed. Refresh the list.',
    'denied',
  )
  const secret: Slack = { kind: 'slack', token, channel, origin: 'https://' + domain.toLowerCase() + '.slack.com' }
  // OAuth checks the granted history scope directly. Preserve the manual bot permission probe.
  if (!selection) await history(secret, { limit: '1' }, signal)
  const slackPosting = selection?.oauth.send ? postingDetails(selection.account, row) : undefined
  if (slackPosting) secret.sharedTeams = sharedTeams(row)
  return { name: 'Slack · ' + domain + ' / #' + name, target: channel, secret, slackPosting }
}

/** Only run for an approved, signed message. Recheck the sender, audience and membership before posting. */
export async function slackPreflight(connector: Connector, secret: Slack, signal: AbortSignal) {
  const expected = connector.work?.slackPosting
  const oauth = secret.oauth
  const changed = 'Slack access, sender or channel changed. Reconnect and review a new message.'
  check(expected && oauth?.send && connector.work?.target === secret.channel, changed, 'denied')
  const sender = await slackProfile(secret.token, signal)
  check(sender.subject === oauth.subject, changed, 'denied')
  const row = await channelInfo(secret.token, secret.channel, signal)
  await verifyAccess(row, secret.token, oauth, signal)
  const actual = postingDetails(sender.account, row)
  check(
    expected.sender === actual.sender &&
      expected.channel === actual.channel &&
      expected.visibility === actual.visibility &&
      expected.shared === actual.shared &&
      secret.sharedTeams === sharedTeams(row),
    changed,
    'denied',
  )
}

/** Exactly one side effect after approval. Never follow redirects or replay an ambiguous response. */
export async function slackPost(secret: Slack, body: string, signal: AbortSignal): Promise<ActionResult> {
  signal.throwIfAborted()
  const text = body.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const uncertain = 'Could not confirm delivery. Check the Slack channel before sending another message.'
  let result: Record<string, unknown>
  try {
    result = await readJson(
      await request(
        'https://slack.com/api/chat.postMessage',
        {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + secret.token, 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            channel: secret.channel,
            text,
            mrkdwn: false,
            parse: 'none',
            link_names: false,
            unfurl_links: false,
            unfurl_media: false,
            unfurl_app_links: false,
          }),
          signal,
        },
        'Slack',
      ),
      256 * 1024,
    )
  } catch {
    throw new ConnectorError(uncertain, 'provider')
  }
  if (result.ok === false) {
    if (
      ['fatal_error', 'internal_error', 'request_timeout', 'service_unavailable'].includes(
        stringValue(result.error),
      )
    )
      throw new ConnectorError(uncertain, 'provider')
    throw new ConnectorError(
      'Slack declined this message. Check channel permissions before trying again.',
      'denied',
    )
  }
  const ts = stringValue(result.ts)
  check(
    result.ok === true && result.channel === secret.channel && timestampPattern.test(ts),
    uncertain,
    'provider',
  )
  return {
    message: 'Message sent to Slack.',
    url: secret.origin + '/archives/' + secret.channel + '/p' + ts.replace('.', ''),
  }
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
  if (secret.oauth) {
    const row = await channelInfo(secret.token, secret.channel, search.signal)
    await verifyAccess(row, secret.token, secret.oauth, search.signal)
  }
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
  if (secret.oauth) {
    const row = await channelInfo(secret.token, secret.channel, signal)
    await verifyAccess(row, secret.token, secret.oauth, signal)
  }
  const data = await history(secret, { limit: '1', latest: key, inclusive: 'true' }, signal)
  const item = message(connector, secret, data.messages[0])
  check(item?.id === key, 'This Slack message is no longer available. Refresh sources.', 'missing')
  return item
}
