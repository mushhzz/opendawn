import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { Connector, GoogleAccess, GoogleService, SourceKind } from '../../shared/connectors.ts'
import { check, ConnectorError, readJson, request, singleLine, stringValue, timeout } from './common.ts'
import { validMailbox } from './mail.ts'
import type { ConnectionStore } from './storage.ts'

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN = 'https://oauth2.googleapis.com/token'
const PROFILE = 'https://openidconnect.googleapis.com/v1/userinfo'
const SCOPES = {
  gmail: 'https://www.googleapis.com/auth/gmail.readonly',
  modifyInbox: 'https://www.googleapis.com/auth/gmail.modify',
  sendMail: 'https://www.googleapis.com/auth/gmail.send',
  calendar: 'https://www.googleapis.com/auth/calendar.events.owned.readonly',
  createEvents: 'https://www.googleapis.com/auth/calendar.events.owned',
  drive: 'https://www.googleapis.com/auth/drive.readonly',
}
const KINDS: Record<GoogleService, SourceKind> = { gmail: 'mail', calendar: 'event', drive: 'file' }

type Pending = {
  verifier: string
  expires: number
  redirectUri: string
  access: GoogleAccess
  exchanging: boolean
  changed: Set<string>
}
const random = () => randomBytes(32).toString('base64url')

function normalize(input: GoogleAccess): GoogleAccess {
  check(
    input &&
      Array.isArray(input.services) &&
      input.services.length > 0 &&
      input.services.every((value) => typeof value === 'string' && Object.hasOwn(KINDS, value)),
    'Choose Gmail, Calendar or Drive.',
  )
  const services = Array.from(new Set(input.services))
  return {
    services,
    sendMail: input.sendMail === true && services.includes('gmail'),
    createEvents: input.createEvents === true && services.includes('calendar'),
    ...(input.modifyInbox === true && services.includes('gmail') ? { modifyInbox: true } : {}),
  }
}

function requestScopes(access: GoogleAccess): string {
  const names = ['openid', 'email']
  for (const service of access.services) {
    if (service === 'gmail' && access.modifyInbox) names.push(SCOPES.modifyInbox)
    else names.push(service === 'calendar' && access.createEvents ? SCOPES.createEvents : SCOPES[service])
  }
  if (access.sendMail) names.push(SCOPES.sendMail)
  return names.join(' ')
}

function granted(requested: GoogleAccess, scope: unknown): GoogleAccess {
  const scopes = new Set(stringValue(scope).split(/\s+/))
  const services = requested.services.filter(
    (name) =>
      scopes.has(SCOPES[name]) ||
      (name === 'calendar' && scopes.has(SCOPES.createEvents)) ||
      (name === 'gmail' && scopes.has(SCOPES.modifyInbox)),
  )
  check(services.length, 'Google did not grant access to any requested service.', 'denied')
  return normalize({
    services,
    sendMail: requested.sendMail && scopes.has(SCOPES.sendMail),
    modifyInbox: requested.modifyInbox && scopes.has(SCOPES.modifyInbox),
    createEvents: requested.createEvents && scopes.has(SCOPES.createEvents),
  })
}

function config() {
  const client_id = process.env.OPENDAWN_GOOGLE_CLIENT_ID?.trim()
  const client_secret = process.env.OPENDAWN_GOOGLE_CLIENT_SECRET?.trim()
  check(
    client_id && client_secret,
    'Configure the Google desktop app client ID and secret before connecting.',
    'denied',
  )
  return { client_id, client_secret }
}

async function token(fields: Record<string, string>, signal?: AbortSignal) {
  const response = await request(
    TOKEN,
    { method: 'POST', body: new URLSearchParams({ ...config(), ...fields }), signal: timeout(12_000, signal) },
    'Google authorization',
  ).catch((error) => {
    if (error instanceof ConnectorError && error.code === 'provider') {
      throw new ConnectorError(
        'Google authorization failed. Reconnect the account and check your OAuth settings.',
        'denied',
      )
    }
    throw error
  })
  const data = await readJson(response, 64 * 1024)
  const accessToken = singleLine(data.access_token, 16_384, 'Google token')
  const expiresIn = Number(data.expires_in)
  check(
    Number.isFinite(expiresIn) && expiresIn > 0 && data.token_type === 'Bearer',
    'Google returned an invalid token.',
    'provider',
  )
  return {
    accessToken,
    refreshToken: stringValue(data.refresh_token),
    expires: Date.now() + expiresIn * 1000,
    scope: data.scope,
  }
}

export class GoogleAuth {
  readonly #store: ConnectionStore
  readonly #pending = new Map<string, Pending>()
  readonly #refreshing = new Map<string, { promise: Promise<string>; controller: AbortController }>()

  constructor(store: ConnectionStore) {
    this.#store = store
  }

  configured(): boolean {
    return Boolean(process.env.OPENDAWN_GOOGLE_CLIENT_ID?.trim() && process.env.OPENDAWN_GOOGLE_CLIENT_SECRET?.trim())
  }

  reset() {
    this.#pending.clear()
    for (const id of this.#refreshing.keys()) this.cancelRefresh(id)
  }

  cancelRefresh(id: string) {
    this.#refreshing.get(id)?.controller.abort(new ConnectorError('This connection has changed.', 'missing'))
    this.#refreshing.delete(id)
  }

  /** The account is unknown until userinfo returns. Keep unrelated sign-ins usable. */
  invalidate(name: string) {
    for (const attempt of this.#pending.values()) attempt.changed.add(name.toLowerCase())
  }

  begin(redirectUri: string, input: GoogleAccess = { services: ['gmail', 'calendar', 'drive'] }) {
    const { client_id } = config()
    const callback = URL.parse(redirectUri)
    check(
      callback &&
        callback.protocol === 'http:' &&
        ['127.0.0.1', '[::1]', 'localhost'].includes(callback.hostname) &&
        !callback.username &&
        !callback.password &&
        !callback.search &&
        !callback.hash,
      'Google authorization requires a local HTTP callback.',
    )
    const access = normalize(input)
    const verifier = random()
    const state = random()
    for (const [key, value] of this.#pending)
      if (!value.exchanging && value.expires <= Date.now()) this.#pending.delete(key)
    check(this.#pending.size < 24, 'Too many pending Google connections. Finish one or wait ten minutes.')
    const url = new URL(AUTH)
    url.search = new URLSearchParams({
      client_id,
      redirect_uri: callback.href,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'select_account consent',
      scope: requestScopes(access),
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString()
    this.#pending.set(state, {
      verifier,
      redirectUri: callback.href,
      access,
      expires: Date.now() + 600_000,
      exchanging: false,
      changed: new Set(),
    })
    return { url: url.href }
  }

  async finish(
    code: string,
    state: string,
    signal: AbortSignal,
    beforeReplace?: (id: string) => void,
  ): Promise<Connector> {
    const pending = this.#pending.get(state)
    check(
      pending && !pending.exchanging && pending.expires > Date.now(),
      'Google authorization expired or the state was invalid. Start again.',
      'denied',
    )
    pending.exchanging = true
    try {
      return await this.#exchange(code, pending, signal, beforeReplace)
    } finally {
      this.#pending.delete(state)
    }
  }

  async #exchange(code: string, pending: Pending, signal: AbortSignal, beforeReplace?: (id: string) => void) {
    const credentials = await token(
      {
        code: singleLine(code, 16_384, 'authorization code'),
        grant_type: 'authorization_code',
        redirect_uri: pending.redirectUri,
        code_verifier: pending.verifier,
      },
      signal,
    )
    const access = granted(pending.access, credentials.scope)
    check(
      credentials.refreshToken,
      'Google did not grant offline access. Reconnect and approve offline access.',
      'denied',
    )
    const profile = await readJson(
      await request(
        PROFILE,
        {
          headers: { Authorization: 'Bearer ' + credentials.accessToken },
          signal: timeout(10_000, signal),
        },
        'Google account',
      ),
      64 * 1024,
    )
    signal.throwIfAborted()
    check(profile.email_verified === true && profile.sub, 'Google did not provide a verified account.', 'denied')
    const name = validMailbox(profile.email)
    const sub = singleLine(profile.sub, 256, 'account identifier')
    const account = name.toLowerCase()
    check(!pending.changed.has(account), 'This Google account changed. Connect again to continue.', 'denied')
    const existing = this.#store
      .list()
      .find((item) => item.kind === 'google' && item.name.toLowerCase() === account)
    const connector: Connector = {
      id: randomUUID(),
      kind: 'google',
      name,
      createdAt: new Date().toISOString(),
      google: access,
      sources: access.services.map((service) => KINDS[service]),
      actions: [],
    }
    if (access.sendMail) connector.actions.push('send_email')
    if (access.createEvents) connector.actions.push('create_event')
    const { accessToken, refreshToken, expires } = credentials
    // A reconnect gets a new id, invalidating all old approval cards for this account.
    if (existing) beforeReplace?.(existing.id)
    this.#store.insert(connector, { kind: 'google', sub, accessToken, refreshToken, expires }, existing?.id)
    this.invalidate(name)
    return connector
  }

  async accessToken(connector: Connector, signal?: AbortSignal, stale?: string): Promise<string> {
    signal?.throwIfAborted()
    const secret = this.#store.secret(connector, 'google')
    if (secret.expires > Date.now() + 60_000 && secret.accessToken !== stale) return secret.accessToken
    let pending = this.#refreshing.get(connector.id)
    if (!pending) {
      // A cancelled search cannot abandon other waiters mid-refresh. Disconnected records are never reinserted.
      const controller = new AbortController()
      const promise = token({ refresh_token: secret.refreshToken, grant_type: 'refresh_token' }, controller.signal)
        .then((updated) => {
          controller.signal.throwIfAborted()
          if (updated.scope) {
            const current = granted(connector.google!, updated.scope)
            check(
              JSON.stringify(current) === JSON.stringify(connector.google),
              'Google permissions changed. Reconnect this account.',
              'denied',
            )
          }
          this.#store.updateSecret(connector, {
            ...secret,
            accessToken: updated.accessToken,
            expires: updated.expires,
            refreshToken: updated.refreshToken || secret.refreshToken,
          })
          return updated.accessToken
        })
        .finally(() => this.#refreshing.delete(connector.id))
      pending = { promise, controller }
      this.#refreshing.set(connector.id, pending)
    }
    const value = await pending.promise
    signal?.throwIfAborted()
    return value
  }
}
