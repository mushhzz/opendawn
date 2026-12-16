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
import { hubspotDetail, hubspotGrant, hubspotSearch } from './hubspot.ts'
import { githubDetail, githubGrant, githubSearch } from './github.ts'
import { notionDetail, notionGrant, notionSearch } from './notion.ts'
import { slackDetail, slackGrant, slackSearch } from './slack.ts'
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
  constructor(store: ConnectionStore) {
    this.#store = store
  }

  async connect(input: WorkInput, signal: AbortSignal): Promise<Connector> {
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
    }[input.service](input, active)
    active.throwIfAborted()
    const { secret, target, name } = grant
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
      work: { target, briefs: input.briefs },
      sources: [sources[kind]],
      actions: [],
    }
    return this.#store.insert(connector, secret)
  }

  setBriefs(id: string, briefs: boolean): Connector {
    const connector = this.#store.get(id)
    check(
      connector.work &&
        (workService(connector.kind) || connector.kind === 'microsoft') &&
        typeof briefs === 'boolean',
      'Select a read-only work source.',
    )
    const secret = this.#store.secret(connector, connector.kind)
    return this.#store.insert({ ...connector, work: { ...connector.work, briefs } }, secret, id)
  }

  search(connector: Connector, search: Search): Promise<SearchResult> {
    check(workService(connector.kind), 'This service does not support work searches.')
    const secret = this.#store.secret(connector, connector.kind)
    if (secret.kind === 'github') return githubSearch(connector, secret, search)
    if (secret.kind === 'slack') return slackSearch(connector, secret, search)
    if (secret.kind === 'hubspot') return hubspotSearch(connector, secret, search)
    if (secret.kind === 'calendly') return calendlySearch(connector, secret, search)
    return notionSearch(connector, secret, search)
  }

  detail(connector: Connector, key: string, signal: AbortSignal): Promise<SourceItem> {
    check(workService(connector.kind), 'This source cannot be opened.')
    const secret = this.#store.secret(connector, connector.kind)
    if (secret.kind === 'github') return githubDetail(connector, secret, key, signal)
    if (secret.kind === 'slack') return slackDetail(connector, secret, key, signal)
    if (secret.kind === 'hubspot') return hubspotDetail(connector, secret, key, signal)
    if (secret.kind === 'calendly') return calendlyDetail(connector, secret, key, signal)
    return notionDetail(connector, secret, key, signal)
  }
}
