import { createHash, randomBytes } from 'node:crypto'
import { hostedServer } from '../../shared/mcp-catalog.ts'
import { endpoint, type HttpConfig } from './mcp-config.ts'
import { check, ConnectorError, readJson, request, stringValue, timeout } from './common.ts'

const invalid = 'The MCP server returned incomplete or invalid OAuth metadata.'
const originError = 'This provider uses an unverified OAuth destination. Check its published server URL.'
const tokenError = 'The service did not return a valid access token. Try signing in again.'
const unsupported = 'This server needs a pre-registered client or a bearer token. Use manual setup.'
const maxBytes = 128 * 1024
type AuthMethod = 'none' | 'client_secret_basic' | 'client_secret_post'
interface Issuer {
  resource: string
  issuer: string
  tokenEndpoint: string
  scope?: string
}
interface Registration extends Issuer {
  clientId: string
  method: AuthMethod
  clientSecret?: string
}
/** Store only in the connector's encrypted credential envelope. */
export interface McpGrant extends Registration {
  expires?: number
  refreshToken?: string
}
export interface Challenge {
  registration: Registration
  redirectUri: string
  state: string
  verifier: string
  expectIssuer: boolean
}
export const nonce = () => randomBytes(32).toString('base64url')

/** No redirects or credentials in metadata requests. Only the published
 * catalog can delegate sign-in to a different issuer or token origin. */
export function oauthTarget(config: HttpConfig) {
  const url = endpoint(config.url, config.trustedOrigin)
  check(
    url.protocol === 'https:' &&
      !/[?#]/.test(url.href) &&
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      !Object.keys(config.headers || {}).length,
    'Sign-in requires an HTTPS server without a query, custom headers or local credentials.',
    'denied',
  )
  const entry = hostedServer(url)
  const issuer = entry?.issuer || url.origin
  const origin = new URL(issuer).origin
  return {
    url,
    entry,
    issuer,
    origin,
    scope: entry?.scope,
    resource: entry?.resource || entry?.url || url.href,
    browserOrigin: entry?.browserOrigin || origin,
    clientOrigin: entry?.clientOrigin || origin,
  }
}
function published(value: unknown, origin: string) {
  const input = stringValue(value)
  const url = URL.parse(input)
  check(
    url &&
      input.length <= 2048 &&
      url.protocol === 'https:' &&
      url.origin === origin &&
      !url.username &&
      !url.password &&
      !/[?#\s\\]/.test(input),
    originError,
    'denied',
  )
  return url
}

async function metadata(urls: string[], signal: AbortSignal) {
  for (const url of new Set(urls)) {
    try {
      const response = await request(
        url,
        { method: 'GET', signal, headers: { Accept: 'application/json' } },
        'MCP discovery',
      )
      return await readJson(response, maxBytes)
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof ConnectorError && error.code === 'missing')) throw error
    }
  }
  throw new ConnectorError(unsupported, 'provider')
}
const supports = (values: unknown, item: string) => Array.isArray(values) && values.includes(item)

/** Public discovery only. Calling this never registers an app or starts an MCP session. */
export async function discoverMcp(config: HttpConfig, signal: AbortSignal) {
  const trust = oauthTarget(config)
  const { url, entry, clientOrigin, browserOrigin, scope } = trust
  const base = url.origin + '/.well-known/oauth-protected-resource'
  const protectedResource = await metadata([base + (url.pathname === '/' ? '' : url.pathname), base], signal)
  const resource = stringValue(protectedResource.resource)
  check(published(resource, url.origin).href === new URL(trust.resource).href, originError, 'denied')
  const issuers = protectedResource.authorization_servers
  check(Array.isArray(issuers) && issuers.length && issuers.length <= 16, invalid, 'provider')
  // A custom endpoint can use a tenant path under its own origin. Never
  // guess between multiple tenants, or silently use an external issuer.
  const issuer = entry ? trust.issuer : stringValue(issuers.length === 1 ? issuers[0] : undefined)
  const authority = published(issuer, trust.origin)
  check(issuers.includes(issuer), originError, 'denied')
  const suffix = authority.pathname.replace(/\/$/, '')
  const data = await metadata(
    [
      authority.origin + '/.well-known/oauth-authorization-server' + suffix,
      authority.origin + '/.well-known/openid-configuration' + suffix,
      authority.origin + suffix + '/.well-known/openid-configuration',
    ],
    signal,
  )
  check(data.issuer === issuer, originError, 'denied')
  check(
    data.registration_endpoint &&
      supports(data.code_challenge_methods_supported, 'S256') &&
      supports(data.response_types_supported, 'code') &&
      (!data.grant_types_supported || supports(data.grant_types_supported, 'authorization_code')),
    unsupported,
    'denied',
  )
  const methods = data.token_endpoint_auth_methods_supported ?? ['client_secret_basic']
  const method = (['none', 'client_secret_basic', 'client_secret_post'] as const).find((m) => supports(methods, m))
  check(method, unsupported, 'denied')
  const advertised = protectedResource.scopes_supported ?? data.scopes_supported
  if (scope && Array.isArray(advertised) && advertised.length)
    check(
      scope.split(' ').every((s) => advertised.includes(s)),
      'This provider changed the sign-in permissions. Check the connection settings.',
      'denied',
    )
  return {
    issuer,
    resource,
    scope,
    method,
    refresh: !data.grant_types_supported || supports(data.grant_types_supported, 'refresh_token'),
    expectIssuer: data.authorization_response_iss_parameter_supported === true,
    registrationEndpoint: published(data.registration_endpoint, clientOrigin).href,
    tokenEndpoint: published(data.token_endpoint, clientOrigin).href,
    authorizationEndpoint: published(data.authorization_endpoint, browserOrigin).href,
  }
}

function credential(value: unknown, message: string) {
  check(typeof value === 'string' && /^[\x21-\x7e]{1,16384}$/.test(value), message, 'provider')
  return value
}

/** Run only after an explicit sign-in click in the originating workspace. */
export async function startMcpConsent(config: HttpConfig, port: number, signal: AbortSignal) {
  check(Number.isInteger(port) && port > 0 && port < 65536, 'Open the local workspace to sign in.')
  const active = timeout(30_000, signal)
  const info = await discoverMcp(config, active)
  const { resource, issuer, scope, tokenEndpoint, method, expectIssuer } = info
  const redirectUri = 'http://127.0.0.1:' + port + '/api/connectors/mcp/oauth/callback'
  const data = await readJson(
    await request(
      info.registrationEndpoint,
      {
        method: 'POST',
        signal: active,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'OpenDawn',
          application_type: 'native',
          redirect_uris: [redirectUri],
          response_types: ['code'],
          grant_types: info.refresh ? ['authorization_code', 'refresh_token'] : ['authorization_code'],
          token_endpoint_auth_method: method,
          scope,
        }),
      },
      'MCP client registration',
    ),
    maxBytes,
  )
  active.throwIfAborted()
  check(
    !data.error &&
      (!data.redirect_uris ||
        (Array.isArray(data.redirect_uris) &&
          data.redirect_uris.length === 1 &&
          data.redirect_uris[0] === redirectUri)) &&
      (!data.token_endpoint_auth_method || data.token_endpoint_auth_method === method),
    unsupported,
    'denied',
  )
  const clientId = credential(data.client_id, unsupported)
  check(clientId.length <= 1024, unsupported)
  const clientSecret = method === 'none' ? undefined : credential(data.client_secret, unsupported)
  const registration = { resource, issuer, scope, tokenEndpoint, clientId, clientSecret, method }
  const state = nonce()
  const verifier = nonce()
  const url = new URL(info.authorizationEndpoint)
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    state,
    resource,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    ...(scope && { scope }),
  }).toString()
  return { url: url.href, challenge: { registration, redirectUri, state, verifier, expectIssuer } }
}

function validateGrant(config: HttpConfig, registration: Registration) {
  const { url, origin, entry, clientOrigin, issuer, resource } = oauthTarget(config)
  published(registration.issuer, origin)
  check(
    (!entry || registration.issuer === issuer) &&
      published(registration.resource, url.origin).href === new URL(resource).href,
    originError,
    'denied',
  )
  return published(registration.tokenEndpoint, clientOrigin)
}

function formValue(s: string) {
  return new URLSearchParams({ v: s }).toString().slice(2)
}
async function tokens(
  config: HttpConfig,
  registration: Registration,
  fields: Record<string, string>,
  signal: AbortSignal,
) {
  const url = validateGrant(config, registration)
  const { method, clientId, clientSecret, resource, scope } = registration
  fields.resource = resource
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (method === 'client_secret_basic' && clientSecret) {
    headers.Authorization =
      'Basic ' + Buffer.from(formValue(clientId) + ':' + formValue(clientSecret)).toString('base64')
  } else {
    fields.client_id = clientId
    if (method === 'client_secret_post' && clientSecret) fields.client_secret = clientSecret
  }
  const data = await readJson(
    await request(
      url,
      {
        method: 'POST',
        signal: timeout(20_000, signal),
        headers,
        body: new URLSearchParams(fields),
      },
      'MCP sign-in',
    ),
    maxBytes,
  )
  signal.throwIfAborted()
  check(!data.error && stringValue(data.token_type).toLowerCase() === 'bearer', tokenError, 'denied')
  const token = credential(data.access_token, tokenError)
  check(/^[a-zA-Z0-9._~+\/=-]+$/.test(token), tokenError)
  if (scope && data.scope !== undefined) {
    const allowed = scope.split(' ')
    const granted = stringValue(data.scope)
      .split(/[\s,]+/)
      .filter(Boolean)
    check(
      granted.length && granted.every((s) => allowed.includes(s)),
      'The provider returned unexpected permissions. Revoke access and reconnect.',
      'denied',
    )
  }
  const seconds = data.expires_in === undefined ? undefined : Number(data.expires_in)
  check(
    seconds === undefined || (Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 31_536_000),
    tokenError,
  )
  const refreshToken =
    data.refresh_token == null ? config.oauth?.refreshToken : credential(data.refresh_token, tokenError)
  const expires = seconds && Date.now() + seconds * 1000
  return { ...config, token, oauth: { ...registration, expires, refreshToken } }
}

export async function finishMcpConsent(
  config: HttpConfig,
  challenge: Challenge,
  code: unknown,
  issuer: unknown,
  signal: AbortSignal,
) {
  const { registration, redirectUri, verifier, expectIssuer } = challenge
  check((issuer === undefined && !expectIssuer) || issuer === registration.issuer, originError, 'denied')
  return tokens(
    config,
    registration,
    {
      grant_type: 'authorization_code',
      code: credential(code, 'Missing or invalid sign-in code.'),
      code_verifier: verifier,
      redirect_uri: redirectUri,
    },
    signal,
  )
}

export async function refreshMcp(config: HttpConfig, signal: AbortSignal) {
  const grant = config.oauth
  check(grant?.refreshToken, 'Sign in to this MCP server again. The session expired.', 'unauthorized')
  return tokens(config, grant, { grant_type: 'refresh_token', refresh_token: grant.refreshToken }, signal)
}
