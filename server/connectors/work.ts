import { randomUUID } from 'node:crypto'
import type {
  Connector,
  SearchResult,
  SourceItem,
  SourceKind,
  WorkInput,
  WorkService,
} from '../../shared/connectors.ts'
import { workService } from '../../shared/connectors.ts'
import { check, timeout } from './common.ts'
import { calendlyDetail, calendlyGrant, calendlySearch } from './calendly.ts'
import { hubspotDetail, hubspotGrant, hubspotSearch, includesHubspot } from './hubspot.ts'
import { githubDetail, githubGrant, githubSearch } from './github.ts'
import { notionDetail, notionGrant, notionSearch } from './notion.ts'
import { slackDetail, slackGrant, slackPost, slackPreflight, slackSearch } from './slack.ts'
import { WorkAuth } from './work-auth.ts'
import { empty, type WorkSelection } from './work-common.ts'
import type { ConnectionStore } from './storage.ts'
import type { Search } from './time.ts'

const sources: Record<WorkService, SourceKind> = {
  github: 'issue',
  slack: 'chat',
  notion: 'page',
  hubspot: 'record',
  calendly: 'event',
}

export class WorkConnections {
  readonly #store: ConnectionStore
  readonly auth: WorkAuth
  constructor(store: ConnectionStore) {
    this.#store = store
    this.auth = new WorkAuth(store)
  }

  confirm(handle: string, choice: string, briefs: boolean, signal: AbortSignal) {
    return this.auth.confirm(handle, choice, signal, (service, selection, active) => {
      const target = service === 'github' ? selection.choice.label : selection.choice.id
      return this.connect({ service, target, briefs }, active, selection)
    })
  }

  async connect(input: WorkInput, signal: AbortSignal, selection?: WorkSelection): Promise<Connector> {
    check(
      workService(input?.service) && typeof input.briefs === 'boolean',
      'Choose a supported service and its access.',
    )
    const active = timeout(20_000, signal)
    const grant = await {
      github: githubGrant,
      slack: slackGrant,
      notion: notionGrant,
      hubspot: hubspotGrant,
      calendly: calendlyGrant,
    }[input.service](input, active, selection)
    active.throwIfAborted()
    const { secret, target, name, slackPosting } = grant
    if (selection) secret.oauth = selection.oauth
    const kind = secret.kind
    check(
      !this.#store.list().some((c) => c.kind === kind && c.work?.target.toLowerCase() === target.toLowerCase()),
      'This source is already connected. Disconnect it before replacing its access.',
      'duplicate',
    )
    const connector: Connector = {
      id: randomUUID(),
      kind,
      name,
      createdAt: new Date().toISOString(),
      work: { target, briefs: input.briefs, ...(slackPosting && { slackPosting }) },
      sources: [sources[kind]],
      actions: slackPosting ? ['send_slack_message'] : [],
    }
    return this.#store.insert(connector, secret)
  }

  setBriefs(id: string, briefs: boolean): Connector {
    const connector = this.#store.get(id)
    check(
      connector.work &&
        (workService(connector.kind) || connector.kind === 'microsoft') &&
        typeof briefs === 'boolean',
      'Select a work source.',
    )
    const secret = this.#store.secret(connector, connector.kind)
    return this.#store.insert({ ...connector, work: { ...connector.work, briefs } }, secret, id)
  }

  async sendSlack(connector: Connector, body: string, signal: AbortSignal) {
    const secret = await this.auth.read(connector, signal, async (secret) => {
      check(secret.kind === 'slack', 'Select a Slack channel.', 'denied')
      await slackPreflight(connector, secret, signal)
      return secret
    })
    // Never retry a post, even after an authorization error or a lost response.
    return slackPost(secret, body, signal)
  }

  async search(connector: Connector, search: Search): Promise<SearchResult> {
    check(workService(connector.kind), 'This service does not support work searches.')
    // An unrelated CRM record must not trigger even a token refresh.
    if (connector.kind === 'hubspot' && !includesHubspot(this.#store.secret(connector, 'hubspot'), search))
      return empty()
    return this.auth.read(connector, search.signal, (secret) => {
      if (secret.kind === 'github') return githubSearch(connector, secret, search)
      if (secret.kind === 'slack') return slackSearch(connector, secret, search)
      if (secret.kind === 'hubspot') return hubspotSearch(connector, secret, search)
      if (secret.kind === 'calendly') return calendlySearch(connector, secret, search)
      return notionSearch(connector, secret, search)
    })
  }

  detail(connector: Connector, key: string, signal: AbortSignal): Promise<SourceItem> {
    check(workService(connector.kind), 'This source cannot be opened.')
    return this.auth.read(connector, signal, (secret) => {
      if (secret.kind === 'github') return githubDetail(connector, secret, key, signal)
      if (secret.kind === 'slack') return slackDetail(connector, secret, key, signal)
      if (secret.kind === 'hubspot') return hubspotDetail(connector, secret, key, signal)
      if (secret.kind === 'calendly') return calendlyDetail(connector, secret, key, signal)
      return notionDetail(connector, secret, key, signal)
    })
  }
}
