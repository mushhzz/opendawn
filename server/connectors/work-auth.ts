import type {
  Connector,
  WorkAccess,
  WorkChoice,
  WorkService,
  WorkSignIn,
  WorkSignInStatus,
} from '../../shared/connectors.ts'
import { workService } from '../../shared/connectors.ts'
import { calendlyChoices } from './calendly.ts'
import { check, ConnectorError, describe, singleLine, timeout } from './common.ts'
import { githubChoices } from './github.ts'
import { hubspotChoices } from './hubspot.ts'
import { notionChoices } from './notion.ts'
import { slackChoices } from './slack.ts'
import type { ConnectionStore } from './storage.ts'
import type { WorkAuthorization, WorkPage, WorkSecret, WorkSelection } from './work-common.ts'
import { checkWorkRegistration, nonce, workConsent, workTokens, type WorkRequest } from './work-oauth.ts'

const discover = {
  slack: slackChoices,
  github: githubChoices,
  notion: notionChoices,
  hubspot: hubspotChoices,
  calendly: calendlyChoices,
}
const expired = 'This sign-in expired or was cancelled. Start again.'
const maxPages = 20
const maxChoices = 1000
type Secret = WorkSecret<WorkService>

interface Attempt {
  request: WorkRequest
  state?: string
  redirectUri: string
  verifier?: string
  expiresAt: number
  timer: NodeJS.Timeout
  controller: AbortController
  session?: WorkAuthorization
  error?: string
  busy?: boolean
  choices: Map<string, WorkChoice>
  overflow?: boolean
  pages: number
  next?: WorkPage['next']
}

/** A provider sees only state. Only the initiating window gets the independent handle used to select and save. */
export class WorkAuth {
  readonly #store: ConnectionStore
  readonly #pending = new Map<string, Attempt>()
  readonly #refresh = new Map<string, { controller: AbortController; promise: Promise<Secret> }>()

  constructor(store: ConnectionStore) {
    this.#store = store
  }

  begin(service: WorkService, access: WorkAccess | undefined, send: boolean, port: number): WorkSignIn {
    check(this.#pending.size < 24, 'Finish a pending sign-in or wait ten minutes.')
    const { url, ...consent } = workConsent(service, access, port, send)
    const handle = nonce()
    const expiresAt = Date.now() + 600_000
    const timer = setTimeout(() => this.cancel(handle), 600_000)
    timer.unref()
    this.#pending.set(handle, {
      ...consent,
      expiresAt,
      timer,
      controller: new AbortController(),
      choices: new Map(),
      pages: 0,
    })
    return { handle, url, expiresAt }
  }

  #attempt(handle: string): Attempt {
    const pending = this.#pending.get(handle)
    check(pending && pending.expiresAt > Date.now(), expired, 'denied')
    if (pending.error) {
      this.cancel(handle)
      throw new ConnectorError(pending.error, 'denied')
    }
    return pending
  }

  /** A browser callback can authorize a temporary session, never create a connection. */
  async callback(service: WorkService, state: string, code: unknown, denied: boolean, signal: AbortSignal) {
    const pending = [...this.#pending.values()].find((p) => p.request.service === service && p.state === state)
    check(state && pending && pending.expiresAt > Date.now(), expired, 'denied')
    pending.state = undefined
    const active = AbortSignal.any([signal, pending.controller.signal])
    try {
      check(!denied, 'Sign-in was cancelled or declined. No connection was saved.', 'denied')
      const session = await workTokens(
        pending.request,
        {
          code: singleLine(code, 16_384, 'authorization code'),
          redirectUri: pending.redirectUri,
          verifier: pending.verifier,
        },
        active,
      )
      active.throwIfAborted()
      pending.session = session
    } catch (error) {
      pending.error = describe(error)
      throw error
    } finally {
      pending.verifier = undefined
    }
  }

  async poll(handle: string, load: 'more' | 'reload' | undefined, signal: AbortSignal): Promise<WorkSignInStatus> {
    const p = this.#attempt(handle)
    if (!p.session || p.busy) return { status: 'waiting' }
    const session = p.session
    const full = () => p.pages >= maxPages || p.choices.size >= maxChoices
    if (!p.pages || load) {
      checkWorkRegistration(p.request)
      const active = timeout(20_000, AbortSignal.any([signal, p.controller.signal]))
      p.busy = true
      try {
        const first = !p.pages || load === 'reload'
        const next = first ? (s: AbortSignal) => discover[p.request.service](session, s) : !full() && p.next
        check(next, 'No more results are available.')
        const page = await next(active)
        active.throwIfAborted()
        if (first) {
          p.choices.clear()
          p.pages = 0
          p.overflow = false
        }
        for (const choice of page.choices) {
          if (p.choices.size >= maxChoices && !p.choices.has(choice.id)) {
            p.overflow = true
            break
          }
          p.choices.set(choice.id, choice)
        }
        p.pages++
        p.next = page.next
      } finally {
        p.busy = false
      }
    }
    return {
      status: 'ready',
      account: session.account,
      choices: [...p.choices.values()],
      more: !!p.next && !full(),
      truncated: !!p.overflow || (!!p.next && full()),
    }
  }

  async confirm(
    handle: string,
    choiceId: string,
    signal: AbortSignal,
    create: (service: WorkService, selection: WorkSelection, signal: AbortSignal) => Promise<Connector>,
  ) {
    const p = this.#attempt(handle)
    const choice = p.choices.get(choiceId)
    check(!p.busy && choice && p.session, 'Choose an item from this sign-in.', 'denied')
    checkWorkRegistration(p.request)
    const active = AbortSignal.any([signal, p.controller.signal])
    p.busy = true
    try {
      const connector = await create(p.request.service, { ...p.session, choice }, active)
      this.cancel(handle)
      return connector
    } finally {
      p.busy = false
    }
  }

  cancel(handle: string) {
    const p = this.#pending.get(handle)
    if (!p) return
    this.#pending.delete(handle)
    clearTimeout(p.timer)
    p.controller.abort(new ConnectorError(expired, 'cancelled'))
  }

  disconnect(id: string, service: WorkService) {
    for (const [handle, p] of this.#pending) if (p.request.service === service) this.cancel(handle)
    this.#refresh.get(id)?.controller.abort(new ConnectorError('This connection was removed.', 'missing'))
    this.#refresh.delete(id)
  }

  reset() {
    for (const handle of this.#pending.keys()) this.cancel(handle)
    for (const { controller } of this.#refresh.values()) controller.abort()
    this.#refresh.clear()
  }

  /** Only reads may be retried. A rejected, non-expiring Notion token can rotate on a 401. */
  async read<T>(connector: Connector, signal: AbortSignal | undefined, perform: (secret: Secret) => Promise<T>) {
    const secret = await this.#current(connector, signal)
    try {
      return await perform(secret)
    } catch (error) {
      if (!(error instanceof ConnectorError && error.code === 'unauthorized' && secret.oauth?.refreshToken))
        throw error
      const fresh = await this.#current(connector, signal, secret.token)
      return perform(fresh)
    }
  }

  async #current(connector: Connector, signal?: AbortSignal, stale?: string): Promise<Secret> {
    signal?.throwIfAborted()
    check(workService(connector.kind), 'Choose a work connection.')
    const secret = this.#store.secret(connector, connector.kind)
    const previous = secret.oauth
    if (!previous) return secret
    const input = {
      service: connector.kind,
      clientId: previous.clientId,
      access: previous.access,
      send: previous.send,
    }
    checkWorkRegistration(input)
    let running = this.#refresh.get(connector.id)
    if (!running) {
      if ((!previous.expires || previous.expires > Date.now() + 60_000) && secret.token !== stale) return secret
      // Refresh tokens are single-use. A cancelled reader or a brief toggle must not lose a rotated token.
      const controller = new AbortController()
      const promise = workTokens(input, { previous }, controller.signal)
        .then(({ token, oauth }) => {
          controller.signal.throwIfAborted()
          checkWorkRegistration(input)
          const current = this.#store.get(connector.id)
          const original = this.#store.secret(current, input.service)
          check(
            original.token === secret.token && original.oauth?.subject === previous.subject,
            'The connection changed. Refresh and try again.',
            'missing',
          )
          const updated = { ...original, token, oauth }
          this.#store.updateSecret(current, updated)
          return updated
        })
        .finally(() => {
          if (this.#refresh.get(connector.id)?.controller === controller) this.#refresh.delete(connector.id)
        })
      running = { controller, promise }
      this.#refresh.set(connector.id, running)
    }
    if (!signal) return running.promise
    const stopped = Promise.withResolvers<never>()
    const abort = () => stopped.reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    try {
      return await Promise.race([running.promise, stopped.promise])
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
}
