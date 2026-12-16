import type { Connector } from '../../shared/connectors.ts'
import type { McpSignIn, McpSignInStatus } from '../../shared/mcp.ts'
import { check, ConnectorError, describe, timeout } from './common.ts'
import type { HttpConfig } from './mcp-config.ts'
import { type Challenge, finishMcpConsent, nonce, oauthTarget, refreshMcp, startMcpConsent } from './mcp-oauth.ts'
import type { ConnectionStore } from './storage.ts'

const expired = 'This sign-in has expired or was cancelled. Start again.'
const duration = 10 * 60_000
interface Attempt {
  name: string
  config: HttpConfig
  launch?: string
  clicked: PromiseWithResolvers<void>
  consume?: () => void
  timer: NodeJS.Timeout
  expiresAt: number
  stop: AbortController
  challenge?: Challenge
  error?: string
  connecting?: boolean
}

async function untilStopped<T>(promise: Promise<T>, signal: AbortSignal) {
  const stopped = Promise.withResolvers<never>()
  const abort = () => stopped.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  try {
    return await Promise.race([promise, stopped.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

/** Browsing the directory is inert. The local click, browser launch and
 * provider callback have separate one-use identifiers. Only the original
 * window's POST can save the connection after a successful tool listing. */
export class McpAuth {
  readonly #store: ConnectionStore
  readonly #attempts = new Map<string, Attempt>()
  readonly #refreshes = new Map<string, { stop: AbortController; promise: Promise<HttpConfig> }>()
  constructor(store: ConnectionStore) {
    this.#store = store
  }

  offer(name: string, config: HttpConfig, consume?: () => void): McpSignIn {
    oauthTarget(config)
    check(!config.oauth && !config.token, 'Only sign in to an unconfigured server.')
    check(this.#attempts.size < 24, 'Finish an existing sign-in and try again.')
    check(
      !this.#store.list().some((c) => c.kind === 'mcp' && c.name === name),
      'That server is already connected. Use a different name to add another account.',
      'duplicate',
    )
    const handle = nonce()
    const launch = nonce()
    const expiresAt = Date.now() + duration
    const timer = setTimeout(() => this.cancel(handle), duration)
    timer.unref()
    this.#attempts.set(handle, {
      name,
      config,
      launch,
      consume,
      timer,
      expiresAt,
      clicked: Promise.withResolvers<void>(),
      stop: new AbortController(),
    })
    return { handle, launch: '/api/connectors/mcp/oauth/launch/' + launch, expiresAt }
  }
  #get(handle: string) {
    const a = this.#attempts.get(handle)
    check(a && a.expiresAt > Date.now(), expired, 'cancelled')
    if (a.error) {
      this.cancel(handle)
      throw new ConnectorError(a.error, 'denied')
    }
    return a
  }
  activate(handle: string) {
    const a = this.#get(handle)
    check(a.launch, expired, 'cancelled')
    a.clicked.resolve()
  }

  async launch(id: string, port: number, signal: AbortSignal) {
    const a = [...this.#attempts.values()].find((v) => v.launch === id)
    check(a && a.expiresAt > Date.now(), expired, 'cancelled')
    const active = AbortSignal.any([signal, a.stop.signal])
    // A browser can open the tab slightly before the click POST arrives.
    // Prefetching or copying this URL cannot start registration by itself.
    await untilStopped(a.clicked.promise, timeout(5000, active))
    active.throwIfAborted()
    check(a.launch === id, expired, 'cancelled')
    a.launch = undefined
    try {
      a.consume?.()
      a.consume = undefined
      const { url, challenge } = await startMcpConsent(a.config, port, active)
      active.throwIfAborted()
      a.challenge = challenge
      return url
    } catch (error) {
      a.error = describe(error)
      throw error
    }
  }

  async callback(state: string, code: unknown, issuer: unknown, denied: boolean, signal: AbortSignal) {
    const a = [...this.#attempts.values()].find((v) => v.challenge?.state === state)
    check(a?.challenge && a.expiresAt > Date.now(), expired, 'cancelled')
    const challenge = a.challenge
    a.challenge = undefined
    const active = AbortSignal.any([signal, a.stop.signal])
    try {
      check(!denied, 'Sign-in was declined. No connection was saved.', 'denied')
      const config = await finishMcpConsent(a.config, challenge, code, issuer, active)
      active.throwIfAborted()
      a.config = config
    } catch (error) {
      a.error = describe(error)
      throw error
    }
  }

  async poll(
    handle: string,
    signal: AbortSignal,
    connect: (name: string, config: HttpConfig, signal: AbortSignal) => Promise<Connector>,
  ): Promise<McpSignInStatus> {
    const a = this.#get(handle)
    if (!a.config.oauth || a.connecting) return { status: 'waiting' }
    a.connecting = true
    try {
      const { id, name } = await connect(a.name, a.config, AbortSignal.any([signal, a.stop.signal]))
      return { status: 'connected', id, name }
    } finally {
      this.cancel(handle)
    }
  }
  cancel(handle: string) {
    const a = this.#attempts.get(handle)
    if (!a) return
    this.#attempts.delete(handle)
    clearTimeout(a.timer)
    a.stop.abort(new ConnectorError(expired, 'cancelled'))
  }
  disconnect(connector: Connector) {
    for (const [handle, a] of this.#attempts) if (a.name === connector.name) this.cancel(handle)
    this.#refreshes.get(connector.id)?.stop.abort()
    this.#refreshes.delete(connector.id)
  }
  reset() {
    for (const handle of this.#attempts.keys()) this.cancel(handle)
    for (const { stop } of this.#refreshes.values()) stop.abort()
    this.#refreshes.clear()
  }

  /** A cancelled caller must not lose a rotated refresh token shared with
   * another caller. Reset and disconnect still cancel the refresh itself. */
  async current(connector: Connector, signal: AbortSignal, stale?: string) {
    signal.throwIfAborted()
    const config = this.#store.secret(connector, 'mcp')
    if ('command' in config || !config.oauth) return config
    let running = this.#refreshes.get(connector.id)
    if (!running) {
      if ((!config.oauth.expires || config.oauth.expires > Date.now() + 30_000) && config.token !== stale)
        return config
      const stop = new AbortController()
      const promise = refreshMcp(config, stop.signal)
        .then((updated) => {
          stop.signal.throwIfAborted()
          const live = this.#store.get(connector.id)
          const previous = this.#store.secret(live, 'mcp')
          check(
            !('command' in previous) &&
              previous.token === config.token &&
              previous.oauth?.refreshToken === config.oauth?.refreshToken &&
              previous.oauth?.clientId === config.oauth?.clientId,
            'The MCP connection changed. Try again.',
            'missing',
          )
          this.#store.updateSecret(live, updated)
          return updated
        })
        .finally(() => {
          if (this.#refreshes.get(connector.id)?.stop === stop) this.#refreshes.delete(connector.id)
        })
      running = { stop, promise }
      this.#refreshes.set(connector.id, running)
    }
    return untilStopped(running.promise, signal)
  }
}
