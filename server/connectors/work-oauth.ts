import { createHash, randomBytes } from 'node:crypto'
import {
  type WorkAccess,
  type WorkService,
  workCallback,
  workService,
  workServices,
} from '../../shared/connectors.ts'
import { check, readJson, record, request, stringValue, timeout } from './common.ts'
import { githubProfile } from './github.ts'
import { notionVersion } from './notion.ts'
import { slackProfile } from './slack.ts'
import type { WorkOAuthSecret } from './storage.ts'
import { label, type WorkAuthorization } from './work-common.ts'

const providers = {
  slack: ['https://slack.com/oauth/v2/authorize', 'https://slack.com/api/oauth.v2.access'],
  github: ['https://github.com/login/oauth/authorize', 'https://github.com/login/oauth/access_token'],
  notion: ['https://api.notion.com/v1/oauth/authorize', 'https://api.notion.com/v1/oauth/token'],
  hubspot: ['https://app.hubspot.com/oauth/authorize', 'https://api.hubapi.com/oauth/2026-09/token'],
  calendly: ['https://auth.calendly.com/oauth/authorize', 'https://auth.calendly.com/oauth/token'],
}

export const nonce = () => randomBytes(32).toString('base64url')

function registration(service: WorkService) {
  check(workService(service), 'Choose a supported work service.')
  const prefix = 'OPENDAWN_' + service.toUpperCase()
  const clientId = process.env[prefix + '_CLIENT_ID']?.trim()
  const secret = service === 'slack' ? undefined : process.env[prefix + '_CLIENT_SECRET']?.trim()
  check(
    clientId &&
      /^[A-Za-z0-9._~-]{1,256}$/.test(clientId) &&
      (service === 'slack' || service === 'calendly' || !!secret) &&
      (!secret || /^[\x21-\x7e]{1,4096}$/.test(secret)),
    'Check the OAuth app credentials for this service, then restart OpenDawn.',
    'denied',
  )
  // Production HubSpot and Calendly registrations require an operator-controlled HTTPS redirect.
  // Never take a redirect, host, port or token endpoint from a caller or a provider response.
  let redirect: string | undefined
  if (service === 'hubspot' || service === 'calendly' || service === 'notion') {
    const value = process.env[prefix + '_REDIRECT_URI']?.trim()
    if (value) {
      const url = URL.parse(value)
      check(
        url &&
          value.length < 2048 &&
          url.protocol === 'https:' &&
          !url.username &&
          !url.password &&
          !value.includes('?') &&
          !value.includes('#') &&
          !/[\s\\]/.test(value),
        'Set a valid HTTPS OAuth redirect without credentials, query parameters or a fragment.',
        'denied',
      )
      redirect = url.href
    }
  }
  return { clientId, secret, redirect }
}

export function configuredWorkOAuth() {
  return workServices.filter((service) => {
    try {
      registration(service)
      return true
    } catch {
      return false
    }
  })
}

function scopes(service: WorkService, access?: WorkAccess, send = false) {
  check(!send || service === 'slack', 'Only Slack supports sending messages.')
  if (service === 'slack') {
    check(access === 'public' || access === 'private', 'Choose a Slack channel type.')
    const prefix = access === 'private' ? 'groups' : 'channels'
    return [prefix + ':read', prefix + ':history', ...(send ? ['chat:write'] : [])]
  }
  if (service === 'hubspot') {
    check(access === 'company' || access === 'deal', 'Choose a HubSpot record type.')
    return ['oauth', access === 'company' ? 'crm.objects.companies.read' : 'crm.objects.deals.read']
  }
  check(access === undefined, 'This service does not support that access selection.')
  if (service === 'calendly') return ['users:read', 'scheduled_events:read']
  if (service === 'github') return ['offline_access']
  return []
}

export interface WorkRequest {
  service: WorkService
  clientId: string
  access?: WorkAccess
  send?: boolean
}

export function workConsent(service: WorkService, access: WorkAccess | undefined, port: number, send = false) {
  check(Number.isInteger(port) && port > 0 && port <= 65535, 'A local callback port is required.')
  const { clientId, redirect } = registration(service)
  const requested = scopes(service, access, send)
  const state = nonce()
  const verifier = service === 'notion' ? undefined : nonce()
  const redirectUri = redirect || workCallback(service, port)
  const url = new URL(providers[service][0])
  url.searchParams.set('client_id', clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('state', state)
  if (service === 'slack') {
    // Desktop redirects are restricted to user scopes. No bot or DM scopes.
    url.searchParams.set('user_scope', requested.join(','))
  } else {
    url.searchParams.set('response_type', 'code')
    if (requested.length) url.searchParams.set('scope', requested.join(' '))
    if (service === 'notion') url.searchParams.set('owner', 'user')
    if (service === 'github') url.searchParams.set('prompt', 'select_account')
  }
  if (verifier) {
    url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'))
    url.searchParams.set('code_challenge_method', 'S256')
  }
  return { url: url.href, state, request: { service, clientId, access, send }, redirectUri, verifier }
}

export function checkWorkRegistration({ service, clientId }: WorkRequest) {
  const current = registration(service)
  check(current.clientId === clientId, 'The work app registration changed. Reconnect this service.', 'denied')
  return current
}

const invalid = 'The service returned an invalid sign-in. Check the app registration and reconnect.'
const permissions =
  'The service granted different permissions. Use a dedicated app with the requested permissions and reconnect.'

function credential(value: unknown) {
  check(typeof value === 'string' && /^[\x21-\x7e]{1,65536}$/.test(value), invalid, 'provider')
  return value
}

function expiry(value: unknown) {
  check(
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 31_536_000,
    invalid,
    'provider',
  )
  return Date.now() + value * 1000
}

function requireScopes(value: unknown, expected: string[]) {
  const granted = Array.isArray(value)
    ? value
    : stringValue(value)
        .split(/[,\s]+/)
        .filter(Boolean)
  check(
    expected.every((name) => granted.includes(name)) && granted.every((name) => expected.includes(name)),
    permissions,
    'denied',
  )
}

async function identity(
  { service, access, send }: WorkRequest,
  data: Record<string, unknown>,
  token: string,
  signal: AbortSignal,
) {
  const expected = scopes(service, access, send)
  if (service === 'slack') {
    requireScopes(data.scope, expected)
    return slackProfile(token, signal)
  }
  if (service === 'github') {
    // A GitHub App user token has no classic OAuth scopes. Check installation permissions in the picker.
    check(data.scope === '' && token.startsWith('ghu_'), permissions, 'denied')
    return githubProfile(token, signal)
  }
  if (service === 'hubspot') {
    requireScopes(data.scopes, expected)
    check(
      typeof data.hub_id === 'number' && Number.isSafeInteger(data.hub_id) && data.hub_id > 0,
      invalid,
      'denied',
    )
    return { subject: String(data.hub_id), account: 'HubSpot account ' + data.hub_id }
  }
  if (service === 'notion') {
    const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
    const workspace = stringValue(data.workspace_id)
    const bot = stringValue(data.bot_id)
    check(uuid.test(workspace) && uuid.test(bot), invalid, 'denied')
    return {
      subject: workspace + ':' + bot,
      account: label(data.workspace_name, 100) || 'Notion workspace ' + workspace.slice(0, 8),
    }
  }
  // Calendly documents scope as optional. /users/me and the selected user's events probe both grants.
  if (data.scope !== undefined) requireScopes(data.scope, expected)
  const owner = stringValue(data.owner)
  check(/^https:\/\/api\.calendly\.com\/users\/[a-zA-Z0-9_-]{8,80}$/.test(owner), invalid, 'denied')
  return { subject: owner, account: 'Your Calendly account' }
}

type Exchange = { code: string; redirectUri: string; verifier?: string } | { previous: WorkOAuthSecret }

export async function workTokens(
  input: WorkRequest,
  exchange: Exchange,
  signal: AbortSignal,
): Promise<WorkAuthorization> {
  const { service, clientId, access } = input
  const { secret } = checkWorkRegistration(input)
  const active = timeout(18_000, signal)
  const headers: Record<string, string> = { Accept: 'application/json' }
  const fields: Record<string, string> = {}
  if ('previous' in exchange) {
    const { refreshToken, refreshExpires } = exchange.previous
    check(
      refreshToken && (!refreshExpires || refreshExpires > Date.now()),
      'This sign-in expired. Disconnect and reconnect the service.',
      'unauthorized',
    )
    fields.grant_type = 'refresh_token'
    fields.refresh_token = refreshToken
  } else {
    fields.grant_type = 'authorization_code'
    fields.redirect_uri = exchange.redirectUri
    fields.code = exchange.code
    if (exchange.verifier) fields.code_verifier = exchange.verifier
  }
  if (service !== 'notion') fields.client_id = clientId
  if (secret && (service === 'notion' || service === 'calendly'))
    headers.Authorization = 'Basic ' + Buffer.from(clientId + ':' + secret).toString('base64')
  else if (secret) fields.client_secret = secret
  if (service === 'notion') {
    headers['Content-Type'] = 'application/json'
    headers['Notion-Version'] = notionVersion
  }
  const result = await readJson(
    await request(
      providers[service][1],
      {
        method: 'POST',
        headers,
        signal: active,
        body: service === 'notion' ? JSON.stringify(fields) : new URLSearchParams(fields),
      },
      'Work authorization',
    ),
    128 * 1024,
  )
  check(!result.error, 'The service declined authorization. Check access and reconnect.', 'denied')
  let data = result
  if (service === 'slack') {
    // The initial exchange nests user credentials. A refresh can return the user token at top level.
    check(
      result.ok === true && !result.is_enterprise_install && !result.bot_user_id && result.token_type !== 'bot',
      'Use a Slack app with PKCE and only the requested user scopes.',
      'denied',
    )
    if (record(result.authed_user) && result.authed_user.access_token) data = result.authed_user
  }
  check(
    stringValue(data.token_type).toLowerCase() === (service === 'slack' ? 'user' : 'bearer'),
    invalid,
    'denied',
  )
  const token = credential(data.access_token)
  const refreshToken = data.refresh_token == null ? undefined : credential(data.refresh_token)
  const expires = data.expires_in === undefined ? undefined : expiry(data.expires_in)
  const refreshExpires =
    data.refresh_token_expires_in === undefined ? undefined : expiry(data.refresh_token_expires_in)
  if (service !== 'notion' && service !== 'slack') check(expires && refreshToken, invalid, 'denied')
  if (expires || 'previous' in exchange) check(refreshToken, invalid, 'denied')
  const { subject, account } = await identity(input, data, token, active)
  active.throwIfAborted()
  if ('previous' in exchange)
    check(
      exchange.previous.subject === subject,
      'The signed-in account changed. Reconnect this service.',
      'denied',
    )
  return {
    token,
    account,
    oauth: { clientId, access, send: input.send, subject, expires, refreshToken, refreshExpires },
  }
}
