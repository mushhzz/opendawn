import { randomBytes, randomUUID } from 'node:crypto'
import type { Connector, MicrosoftAccess, MicrosoftSignIn, MicrosoftStatus } from '../../shared/connectors.ts'
import { check, ConnectorError, readJson, request, singleLine, stringValue, timeout } from './common.ts'
import { validMailbox } from './mail.ts'
import type { ConnectionStore, Secret } from './storage.ts'

type Auth = Extract<Secret, { kind: 'microsoft' }>
type Config = Pick<Auth, 'clientId' | 'tenant'>
type Tokens = Pick<Auth, 'accessToken' | 'refreshToken' | 'expires'>
interface Refresh {
  controller: AbortController
  promise: Promise<string>
  readers: number
}
interface Pending {
  device: string
  config: Config
  options: MicrosoftAccess
  next: number
  interval: number
  expires: number
  busy: boolean
  controller: AbortController
  timer: NodeJS.Timeout
  ready?: { account: string; secret: Auth }
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
function config(): Config {
  const clientId = process.env.OPENDAWN_MICROSOFT_CLIENT_ID?.trim().toLowerCase()
  const tenant = process.env.OPENDAWN_MICROSOFT_TENANT?.trim().toLowerCase() || 'common'
  check(
    clientId &&
      uuid.test(clientId) &&
      (['common', 'organizations', 'consumers'].includes(tenant) || uuid.test(tenant)),
    'Configure a valid Microsoft public client ID and tenant before connecting Outlook.',
    'denied',
  )
  return { clientId, tenant }
}

function scopes(services: Connector['sources']) {
  return [
    'User.Read',
    ...(services.includes('mail') ? ['Mail.Read'] : []),
    ...(services.includes('event') ? ['Calendars.Read'] : []),
  ]
}

async function identity(
  config: Config,
  endpoint: 'devicecode' | 'token',
  fields: Record<string, string>,
  signal: AbortSignal,
) {
  const active = timeout(12_000, signal)
  active.throwIfAborted()
  try {
    const response = await fetch(
      'https://login.microsoftonline.com/' + config.tenant + '/oauth2/v2.0/' + endpoint,
      {
        method: 'POST',
        redirect: 'error',
        signal: active,
        body: new URLSearchParams({ client_id: config.clientId, ...fields }),
      },
    )
    const data = await readJson(response, 128 * 1024)
    if (response.ok) return data
    if (
      response.status === 400 &&
      fields.device_code &&
      ['authorization_pending', 'slow_down'].includes(stringValue(data.error))
    )
      return { error: data.error }
    if (data.error === 'authorization_declined')
      throw new ConnectorError('Microsoft sign-in was declined.', 'denied')
    if (data.error === 'expired_token' || data.error === 'bad_verification_code')
      throw new ConnectorError('That Microsoft sign-in expired. Start again.', 'denied')
    if (response.status === 429)
      throw new ConnectorError('Microsoft has limited sign-ins. Try again later.', 'provider')
    throw new ConnectorError(
      'Microsoft could not authorize this app. Check your tenant and permissions, then reconnect.',
      'denied',
    )
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ConnectorError) throw error
    throw new ConnectorError('Could not reach Microsoft sign-in. Check your internet connection.', 'offline')
  }
}

function tokens(data: Record<string, unknown>, services: Connector['sources'], prior?: Auth): Tokens {
  const required = scopes(services).map((s) => s.toLowerCase())
  const granted = new Set(
    stringValue(data.scope)
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .map((s) => s.replace(/^https:\/\/graph\.microsoft\.com\//, '')),
  )
  const expected = new Set([...required, 'offline_access', 'openid', 'profile', 'email'])
  check(
    required.every((s) => granted.has(s)) && [...granted].every((s) => expected.has(s)),
    'Microsoft granted different permissions. Use a dedicated read-only app registration and reconnect.',
    'denied',
  )
  const seconds = data.expires_in
  check(
    data.token_type === 'Bearer' &&
      typeof seconds === 'number' &&
      Number.isSafeInteger(seconds) &&
      seconds > 60 &&
      seconds <= 86400,
    'Microsoft returned an invalid session. Connect again.',
    'provider',
  )
  const accessToken = singleLine(data.access_token, 65_536, 'Microsoft session')
  const refreshToken = singleLine(
    data.refresh_token ?? prior?.refreshToken,
    65_536,
    'Microsoft offline authorization',
  )
  return { accessToken, refreshToken, expires: Date.now() + seconds * 1000 }
}

async function profile(token: string, signal: AbortSignal) {
  const response = await request(
    'https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName',
    {
      signal: timeout(10_000, signal),
      headers: { Authorization: 'Bearer ' + token },
    },
    'Microsoft account',
  )
  const account = await readJson(response, 64 * 1024)
  const sub = singleLine(account.id, 256, 'Microsoft account ID')
  const name = validMailbox(account.mail || account.userPrincipalName)
  return { sub, name }
}

function checkRegistration(secret: Config) {
  const current = config()
  check(
    current.clientId === secret.clientId && current.tenant === secret.tenant,
    'Microsoft app configuration changed. Disconnect and start sign-in again.',
    'denied',
  )
}

const expired = 'This Microsoft sign-in expired or was cancelled. Start again.'
const notCurrent = () => new ConnectorError(expired, 'cancelled')

/** Device codes and unconfirmed tokens are short-lived, never serialized into workspace state.
 * A separate local confirmation is required after Microsoft identifies the account. */
export class MicrosoftAuth {
  readonly #store: ConnectionStore
  readonly #pending = new Map<string, Pending>()
  readonly #refreshing = new Map<string, Refresh>()

  constructor(store: ConnectionStore) {
    this.#store = store
  }
  configured() {
    try {
      config()
      return true
    } catch {
      return false
    }
  }

  async begin(options: MicrosoftAccess, signal: AbortSignal): Promise<MicrosoftSignIn> {
    check(
      Array.isArray(options.services) &&
        options.services.length >= 1 &&
        options.services.length <= 2 &&
        options.services.every((s) => s === 'mail' || s === 'event') &&
        typeof options.briefs === 'boolean',
      'Choose Outlook Mail, Calendar or both.',
    )
    const registration = config()
    const access = { services: [...new Set(options.services)], briefs: options.briefs }
    const data = await identity(
      registration,
      'devicecode',
      { scope: [...scopes(access.services), 'offline_access'].join(' ') },
      signal,
    )
    signal.throwIfAborted()
    const url = stringValue(data.verification_uri)
    const code = stringValue(data.user_code)
    const seconds = data.expires_in
    const interval = data.interval ?? 5
    check(
      /^https:\/\/(?:www\.)?microsoft\.com\/(?:devicelogin|link)\/?$/i.test(url) &&
        /^[A-Z0-9-]{4,24}$/.test(code) &&
        typeof seconds === 'number' &&
        Number.isInteger(seconds) &&
        seconds > 0 &&
        seconds <= 3600 &&
        typeof interval === 'number' &&
        Number.isInteger(interval) &&
        interval >= 1 &&
        interval <= 60,
      'Microsoft returned an unsupported verification link or code.',
      'provider',
    )
    const device = singleLine(data.device_code, 16_384, 'Microsoft device authorization')
    check(this.#pending.size < 6, 'Finish or cancel an existing Microsoft sign-in before starting more.')
    const handle = randomBytes(32).toString('base64url')
    const expiresAt = Date.now() + seconds * 1000
    const wait = interval * 1000
    const timer = setTimeout(() => this.cancel(handle), seconds * 1000).unref()
    this.#pending.set(handle, {
      config: registration,
      device,
      options: access,
      interval: wait,
      expires: expiresAt,
      timer,
      next: Date.now() + wait,
      busy: false,
      controller: new AbortController(),
    })
    return { handle, url, code, expiresAt, wait }
  }

  #attempt(handle: string) {
    const attempt = this.#pending.get(handle)
    if (!attempt || attempt.expires <= Date.now()) {
      this.cancel(handle)
      throw notCurrent()
    }
    checkRegistration(attempt.config)
    return attempt
  }

  async poll(handle: string, signal: AbortSignal): Promise<MicrosoftStatus> {
    const attempt = this.#attempt(handle)
    if (attempt.ready) return { status: 'ready', account: attempt.ready.account }
    const delta = attempt.next - Date.now()
    if (attempt.busy || delta > 0) return { status: 'waiting', wait: attempt.busy ? attempt.interval : delta }
    attempt.busy = true
    const active = AbortSignal.any([signal, attempt.controller.signal])
    try {
      const data = await identity(
        attempt.config,
        'token',
        {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          device_code: attempt.device,
        },
        active,
      )
      active.throwIfAborted()
      this.#attempt(handle)
      if (data.error === 'authorization_pending' || data.error === 'slow_down') {
        if (data.error === 'slow_down') attempt.interval += 5000
        attempt.next = Date.now() + attempt.interval
        return { status: 'waiting', wait: attempt.interval }
      }
      const grant = tokens(data, attempt.options.services)
      const { sub, name } = await profile(grant.accessToken, active)
      active.throwIfAborted()
      this.#attempt(handle)
      check(
        !this.#store
          .list()
          .some((c) => c.kind === 'microsoft' && c.work?.target.toLowerCase() === name.toLowerCase()),
        'This Outlook account is already connected. Disconnect it first to change its services.',
        'duplicate',
      )
      attempt.ready = { account: name, secret: { kind: 'microsoft', ...attempt.config, ...grant, sub } }
      attempt.device = ''
      return { status: 'ready', account: name }
    } catch (error) {
      this.cancel(handle)
      throw error
    } finally {
      attempt.busy = false
    }
  }

  confirm(handle: string, account: string): Connector {
    const attempt = this.#attempt(handle)
    const grant = attempt.ready
    check(
      grant && grant.account === account && grant.secret.expires > Date.now(),
      'Finish Microsoft sign-in and confirm the displayed account.',
      'denied',
    )
    this.cancel(handle)
    const connector: Connector = {
      id: randomUUID(),
      kind: 'microsoft',
      name: 'Outlook · ' + account,
      createdAt: new Date().toISOString(),
      actions: [],
      sources: attempt.options.services,
      work: { target: account, briefs: attempt.options.briefs },
    }
    check(
      !this.#store
        .list()
        .some((c) => c.kind === 'microsoft' && c.work?.target.toLowerCase() === account.toLowerCase()),
      'This Outlook account is already connected. Disconnect it first to change its services.',
      'duplicate',
    )
    return this.#store.insert(connector, grant.secret)
  }

  cancel(handle: string) {
    const request = this.#pending.get(handle)
    if (!request) return
    this.#pending.delete(handle)
    clearTimeout(request.timer)
    request.controller.abort(notCurrent())
  }
  cancelPending() {
    for (const handle of this.#pending.keys()) this.cancel(handle)
  }
  cancelRefresh(id: string) {
    this.#refreshing.get(id)?.controller.abort(new ConnectorError('This connection changed.', 'missing'))
    this.#refreshing.delete(id)
  }
  reset() {
    this.cancelPending()
    for (const id of this.#refreshing.keys()) this.cancelRefresh(id)
  }

  async #renew(connector: Connector, secret: Auth, signal: AbortSignal) {
    const data = await identity(
      secret,
      'token',
      {
        grant_type: 'refresh_token',
        refresh_token: secret.refreshToken,
        scope: [...scopes(connector.sources), 'offline_access'].join(' '),
      },
      signal,
    )
    const grant = tokens(data, connector.sources, secret)
    const { sub, name } = await profile(grant.accessToken, signal)
    signal.throwIfAborted()
    checkRegistration(secret)
    check(
      sub === secret.sub && name.toLowerCase() === connector.work?.target.toLowerCase(),
      'The Microsoft account changed. Disconnect and reconnect Outlook.',
      'denied',
    )
    this.#store.updateSecret(connector, { ...secret, ...grant })
    return grant.accessToken
  }

  async token(connector: Connector, signal?: AbortSignal, stale?: string): Promise<string> {
    signal?.throwIfAborted()
    const secret = this.#store.secret(connector, 'microsoft')
    checkRegistration(secret)
    if (secret.expires > Date.now() + 60_000 && secret.accessToken !== stale) return secret.accessToken
    let future = this.#refreshing.get(connector.id)
    if (!future) {
      const controller = new AbortController()
      const promise = this.#renew(connector, secret, controller.signal).finally(() => {
        if (this.#refreshing.get(connector.id)?.controller === controller) this.#refreshing.delete(connector.id)
      })
      future = { controller, promise, readers: 0 }
      this.#refreshing.set(connector.id, future)
    }
    // Stop waiting immediately on cancellation without ending another reader's rotation.
    if (!signal) return future.promise
    const active = future
    active.readers++
    const stopped = Promise.withResolvers<never>()
    const abort = () => stopped.reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    try {
      return await Promise.race([active.promise, stopped.promise])
    } finally {
      signal.removeEventListener('abort', abort)
      active.readers--
      if (signal.aborted && !active.readers && this.#refreshing.get(connector.id) === active)
        this.cancelRefresh(connector.id)
    }
  }
}
