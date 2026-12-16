import type { DatabaseSync } from 'node:sqlite'
import type {
  ActionResult,
  AppleChangeRequest,
  Connector,
  ConnectorAction,
  ConnectorOptions,
  ConnectorProposal,
  GmailInboxRequest,
  GmailInboxProposal,
  GmailInboxResult,
  GoogleAccess,
  McpInput,
  MicrosoftAccess,
  SearchOptions,
  SearchResult,
  SourceItem,
  SourceKind,
  WorkAccess,
  WorkInput,
  WorkService,
} from '../../shared/connectors.ts'
import { workService } from '../../shared/connectors.ts'
import { configuredWorkOAuth } from './work-oauth.ts'
import { WorkConnections } from './work.ts'
import { FOLDER_EXTENSIONS, propose } from './actions.ts'
import { Apple } from './apple.ts'
import { check, ConnectorError, describe, pool, singleLine, timeout } from './common.ts'
import { ensureFolder, Folders } from './folder.ts'
import { MicrosoftAuth } from './microsoft-auth.ts'
import { Microsoft } from './microsoft.ts'
import { Google } from './google.ts'
import { GoogleAuth } from './google-auth.ts'
import { GmailInbox } from './gmail-inbox.ts'
import { Mcp, mcpOrigins } from './mcp.ts'
import type { McpImport, McpScan, McpSignInRequest } from '../../shared/mcp.ts'
import { ConnectionStore } from './storage.ts'
import { BINARY_EXTENSIONS } from './parser.ts'
import { order, searchOptions, type Search } from './time.ts'

export { ConnectorError } from './common.ts'

/** A busy inbox should not displace the whole calendar from a brief. */
function rank(items: SourceItem[], search: Search): SourceItem[] {
  const groups: SourceItem[][] = []
  const kinds: SourceKind[] = ['event', 'reminder', 'mail', 'issue', 'chat', 'page', 'record', 'file', 'tool']
  const title = search.query.toLowerCase()
  for (const kind of kinds) {
    const matches = items.filter((item) => item.kind === kind)
    if (!matches.length) continue
    groups.push(
      matches.sort(
        (a, b) =>
          Number(b.title.toLowerCase().includes(title)) - Number(a.title.toLowerCase().includes(title)) ||
          order(a, b, search.now),
      ),
    )
  }
  const result: SourceItem[] = []
  for (let index = 0; index < search.limit; index++) {
    for (const group of groups) {
      if (group[index]) result.push(group[index])
      if (result.length >= search.limit) return result
    }
  }
  return result
}

export class Connectors {
  readonly #store: ConnectionStore
  readonly #folders: Folders
  readonly #google: Google
  readonly #inbox: GmailInbox
  readonly #mcp: Mcp
  readonly #apple: Apple
  readonly #work: WorkConnections
  readonly #microsoft: Microsoft
  readonly #workSession = new AbortController()
  onChange?: () => void
  /** Current workspace zone for floating dates opened via a stable citation. */
  timeZone?: () => string
  readonly #lifetimes = new Map<string, AbortController>()
  #workspace = new AbortController()
  readonly inboxPath: string
  readonly examplesPath: string

  constructor(db: DatabaseSync, dataDir: string) {
    this.#store = new ConnectionStore(db, dataDir)
    this.#work = new WorkConnections(this.#store)
    this.#microsoft = new Microsoft(new MicrosoftAuth(this.#store))
    this.#folders = new Folders(this.#store, dataDir)
    this.#google = new Google(new GoogleAuth(this.#store))
    this.#inbox = new GmailInbox(this.#store, this.#google, (id, signal) => this.#signal(id, signal))
    this.#mcp = new Mcp(this.#store)
    this.#apple = new Apple(this.#store, dataDir, () => this.onChange?.())
    this.inboxPath = this.#folders.inboxPath
    this.examplesPath = this.#folders.examplesPath
  }

  list(): Connector[] {
    return this.#store.list().map((c) => this.#apple.status(c))
  }

  /** Called after the production server has successfully bound its loopback port. */
  serveApple(port: number): void {
    if (process.platform === 'darwin') this.#apple.serve(port)
  }

  workspaceProof(challenge: string, port: number): string | undefined {
    return this.#apple.workspaceProof(challenge, port)
  }

  reviewAppleChange(input: AppleChangeRequest, signal: AbortSignal, checkStart?: (start: string) => void) {
    return this.#apple.reviewChange(input, signal, this.timeZone?.(), checkStart)
  }
  confirmAppleChange(id: string, signal: AbortSignal, checkStart?: (start: string) => void) {
    return this.#apple.confirmChange(id, signal, checkStart)
  }
  cancelAppleChange(id: string) {
    this.#apple.cancelChange(id)
  }

  closeApple(): void {
    this.#apple.close()
  }

  options(): ConnectorOptions {
    return {
      appleAvailable: this.#apple.available,
      inboxPath: this.inboxPath,
      examplesPath: this.examplesPath,
      googleConfigured: this.#google.auth.configured(),
      microsoftConfigured: this.#microsoft.auth.configured(),
      workOAuth: configuredWorkOAuth(),
      mcpOrigins: mcpOrigins(),
      mcpRestricted: Boolean(process.env.OPENDAWN_MCP_ORIGINS?.trim()),
      folderExtensions: [...FOLDER_EXTENSIONS, ...BINARY_EXTENSIONS],
      writableExtensions: [...FOLDER_EXTENSIONS],
    }
  }

  connectFolder(path: string): Connector {
    return this.#folders.connect(path)
  }

  connectInbox(examples = false): Connector {
    const path = examples ? this.examplesPath : this.inboxPath
    ensureFolder(path)
    return this.connectFolder(path)
  }

  beginGoogle(redirectUri: string, access?: GoogleAccess): { url: string } {
    return this.#google.auth.begin(redirectUri, access)
  }

  /** Only the manual Inbox route can prepare this review, after checking its displayed item. */
  proposeGmailInbox(input: GmailInboxRequest, signal?: AbortSignal): Promise<GmailInboxProposal> {
    return this.#inbox.propose(input, signal)
  }

  /** Only the local follow-up worker calls this, using an accepted send receipt. */
  async threadActivity(connection: string, sent: string, signal: AbortSignal) {
    const account = this.#store.get(connection)
    check(
      account.kind === 'google' && account.google?.services.includes('gmail'),
      'The original Gmail connection is unavailable.',
      'missing',
    )
    const active = this.#signal(connection, signal)
    const result = await this.#google.threadActivity(account, sent, active)
    active.throwIfAborted()
    return result
  }

  /** Approve a previously persisted, exact Gmail review. This is intentionally separate from model tools. */
  executeGmailInboxApproved(
    proposal: GmailInboxProposal,
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<GmailInboxResult> {
    return this.#inbox.executeApproved(proposal, approvalId, signal)
  }

  async finishGoogle(code: string, state: string, beforeReplace?: (id: string) => void): Promise<Connector> {
    const { signal } = this.#workspace
    const connector = await this.#google.auth.finish(code, state, signal, beforeReplace)
    signal.throwIfAborted()
    // Cancel any outstanding work against a replaced authorization.
    const active = new Set(this.list().map((item) => item.id))
    for (const id of this.#lifetimes.keys()) if (!active.has(id)) this.#stop(id)
    return connector
  }

  closeWork() {
    this.#workSession.abort(new ConnectorError('The workspace is closing.', 'cancelled'))
    this.#work.auth.reset()
    this.#microsoft.auth.reset()
    for (const item of this.#store.list()) if (item.work) this.#stop(item.id)
  }

  #setup(signal?: AbortSignal) {
    return AbortSignal.any([this.#workspace.signal, this.#workSession.signal, ...(signal ? [signal] : [])])
  }

  connectWork(input: WorkInput, signal?: AbortSignal): Promise<Connector> {
    return this.#work.connect(input, this.#setup(signal))
  }

  beginWorkOAuth(service: WorkService, access: WorkAccess | undefined, send: boolean, port: number) {
    this.#setup().throwIfAborted()
    return this.#work.auth.begin(service, access, send, port)
  }
  finishWorkOAuth(service: WorkService, state: string, code: unknown, denied: boolean, signal?: AbortSignal) {
    return this.#work.auth.callback(service, state, code, denied, this.#setup(signal))
  }
  pollWorkOAuth(handle: string, load?: 'more' | 'reload', signal?: AbortSignal) {
    return this.#work.auth.poll(handle, load, this.#setup(signal))
  }
  confirmWorkOAuth(handle: string, choice: string, briefs: boolean, signal?: AbortSignal) {
    return this.#work.confirm(handle, choice, briefs, this.#setup(signal))
  }
  cancelWorkOAuth(handle: string) {
    this.#work.auth.cancel(handle)
  }

  beginMicrosoft(input: MicrosoftAccess, signal?: AbortSignal) {
    return this.#microsoft.auth.begin(input, this.#setup(signal))
  }
  pollMicrosoft(handle: string, signal?: AbortSignal) {
    return this.#microsoft.auth.poll(handle, this.#setup(signal))
  }
  cancelMicrosoft(handle: string) {
    this.#microsoft.auth.cancel(handle)
  }
  confirmMicrosoft(handle: string, account: string) {
    return this.#microsoft.auth.confirm(handle, account)
  }

  workBriefs(id: string, briefs: boolean): Connector {
    const connection = this.#work.setBriefs(id, briefs)
    this.#stop(id)
    return connection
  }

  connectMcp(input: McpInput, signal?: AbortSignal): Promise<Connector> {
    const workspace = this.#workspace.signal
    return this.#mcp.connect(input, signal ? AbortSignal.any([signal, workspace]) : workspace)
  }

  previewMcp(input: McpScan) {
    return this.#mcp.imports.scan(input)
  }
  offerMcp(input: McpSignInRequest) {
    return this.#mcp.offer(input)
  }
  activateMcp(handle: string) {
    this.#mcp.auth.activate(handle)
  }
  launchMcp(id: string, port: number, signal: AbortSignal) {
    return this.#mcp.auth.launch(id, port, signal)
  }
  finishMcp(state: string, code: unknown, issuer: unknown, denied: boolean, signal: AbortSignal) {
    return this.#mcp.auth.callback(state, code, issuer, denied, signal)
  }
  pollMcp(handle: string, signal: AbortSignal) {
    return this.#mcp.poll(handle, AbortSignal.any([signal, this.#workspace.signal]))
  }
  cancelMcp(handle: string) {
    this.#mcp.auth.cancel(handle)
  }
  discardMcp(batch: string) {
    this.#mcp.imports.cancel(batch)
  }
  importMcp(input: McpImport, signal?: AbortSignal) {
    const workspace = this.#workspace.signal
    return this.#mcp.importServer(input, signal ? AbortSignal.any([signal, workspace]) : workspace)
  }
  closeMcp() {
    this.#mcp.close()
  }

  /** Inside the workspace transaction. A broken inbox must roll back the entire reset. */
  resetStorage(): void {
    this.#store.reset()
    this.connectInbox()
  }

  /** Immediately after commit. A failed reset must leave active connections and sign-ins intact. */
  finishReset(): void {
    this.#mcp.imports.reset()
    this.#mcp.auth.reset()
    this.#workspace.abort(new ConnectorError('The workspace was reset. Connect again to continue.', 'cancelled'))
    this.#workspace = new AbortController()
    this.#google.auth.reset()
    this.#microsoft.auth.reset()
    this.#work.auth.reset()
    this.#apple.reset()
    for (const id of this.#lifetimes.keys()) this.#stop(id)
  }

  disconnect(id: string): void {
    const connector = this.#store.get(id)
    this.#store.remove(id)
    this.#stop(id)
    if (connector.kind === 'google') this.#google.auth.invalidate(connector.name)
    if (connector.kind === 'microsoft') this.#microsoft.auth.cancelPending()
    if (connector.kind === 'mcp') this.#mcp.auth.disconnect(connector)
    if (workService(connector.kind)) this.#work.auth.disconnect(id, connector.kind)
    if (connector.apple) this.#apple.forget(connector.apple)
  }

  #stop(id: string): void {
    this.#lifetimes.get(id)?.abort(new ConnectorError('This connection has been disconnected.', 'missing'))
    this.#lifetimes.delete(id)
    this.#google.auth.cancelRefresh(id)
    this.#microsoft.auth.cancelRefresh(id)
  }

  #signal(id: string, signal?: AbortSignal): AbortSignal {
    const controller = this.#lifetimes.get(id) ?? new AbortController()
    this.#lifetimes.set(id, controller)
    return signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  }

  search(query: string, options: SearchOptions = {}): Promise<SearchResult> {
    return this.#search(searchOptions(query, options, false))
  }

  recent(options: SearchOptions = {}): Promise<SearchResult> {
    return this.#search(searchOptions('', options, true))
  }

  #read(connector: Connector, options: Search): SearchResult | Promise<SearchResult> {
    switch (connector.kind) {
      case 'folder':
        return this.#folders.search(connector, options)
      case 'google':
        return this.#google.search(connector, options)
      case 'apple':
        return this.#apple.search(connector, options)
      case 'mcp':
        return this.#mcp.search(connector, options)
      case 'microsoft':
        return this.#microsoft.search(connector, options)
      default:
        return this.#work.search(connector, options)
    }
  }

  async #search(search: Search): Promise<SearchResult> {
    const workspace = this.#workspace.signal
    const available = (connector: Connector) =>
      (!search.kind || connector.sources.includes(search.kind)) &&
      (!search.provider || connector.kind === search.provider) &&
      !(search.background && connector.work && !connector.work.briefs)
    const sources = (search.connectorId ? [this.#store.get(search.connectorId)] : this.#store.list()).filter(
      available,
    )
    const result: SearchResult = { items: [], errors: [], truncated: false }
    const deadline = timeout(30_000, search.signal ? AbortSignal.any([search.signal, workspace]) : workspace)
    await pool(sources, 3, async (connector) => {
      const connectorId = connector.id
      try {
        deadline.throwIfAborted()
        // A queued read may wait behind several other accounts. Recheck
        // the current grant immediately before starting provider work.
        const current = this.#store.get(connectorId)
        if (!available(current)) return
        const signal = this.#signal(connectorId, deadline)
        const options = { ...search, signal }
        const found = await this.#read(current, options)
        signal.throwIfAborted()
        result.truncated ||= found.truncated || found.items.length > search.limit
        result.items.push(...rank(found.items, search))
        result.errors.push(...found.errors)
      } catch (error) {
        search.signal?.throwIfAborted()
        result.errors.push({ connectorId, message: deadline.aborted ? 'Connection timed out.' : describe(error) })
      }
    })
    workspace.throwIfAborted()
    search.signal?.throwIfAborted()
    // A fast source can disappear while another source is still being read.
    const connected = new Set(
      this.#store
        .list()
        .filter(available)
        .map((c) => c.id),
    )
    result.items = result.items.filter((item) => connected.has(item.connectorId))
    result.truncated ||= result.items.length > search.limit
    result.items = rank(result.items, search).map((item) => ({ ...item, id: this.#store.itemId(item) }))
    return result
  }

  async detail(itemId: string, signal?: AbortSignal, background = false): Promise<SourceItem> {
    const [id, kind, key] = this.#store.parseId(itemId)
    const connector = this.#store.get(id)
    check(connector.sources.includes(kind), 'This source is no longer available.', 'missing')
    check(
      !background || !connector.work || connector.work.briefs,
      'This source is disabled for background work.',
      'denied',
    )
    const active = this.#signal(id, timeout(25_000, signal))
    active.throwIfAborted()
    let item: SourceItem
    switch (connector.kind) {
      case 'folder':
        item = await this.#folders.detail(connector, kind, key, active)
        break
      case 'google':
        item = await this.#google.detail(connector, kind, key, active)
        break
      case 'apple':
        item = await this.#apple.detail(connector, key, active, this.timeZone?.())
        break
      case 'microsoft':
        item = await this.#microsoft.detail(connector, kind, key, active, this.timeZone?.())
        break
      case 'mcp':
        item = this.#mcp.detail(connector, key)
        break
      default:
        item = await this.#work.detail(connector, key, active)
    }
    active.throwIfAborted()
    return { ...item, id: itemId }
  }

  propose(input: ConnectorAction): ConnectorProposal {
    const connector = this.#store.get(input?.connectorId)
    const proposal = propose(this.#apple.status(connector), input)
    if (connector.apple) proposal.appleGrant = this.#apple.authorization(connector)
    return { ...proposal, signature: this.#store.sign(proposal) }
  }

  /** Only call after a human approves this exact, persisted proposal. Never expose this method to a model. */
  async executeApproved(
    input: ConnectorProposal,
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<ActionResult> {
    signal?.throwIfAborted()
    const proposal = structuredClone(input)
    this.#store.verify(proposal)
    const connector = this.#store.get(proposal.action.connectorId)
    if (connector.apple)
      check(
        this.#apple.authorization(connector) === proposal.appleGrant,
        'Apple creation access changed. Review a new item in the Mac app.',
        'denied',
      )
    const normalized = propose(this.#apple.status(connector), proposal.action)
    check(
      normalized.title === proposal.title && normalized.preview === proposal.preview,
      'Action details changed. Review a fresh proposal first.',
      'denied',
    )
    const action = normalized.action
    const active = this.#signal(connector.id, signal)
    active.throwIfAborted()
    this.#store.claim(proposal.id, singleLine(approvalId, 256, 'approval id'))
    try {
      let result: ActionResult
      if (connector.apple) result = await this.#apple.execute(connector, proposal, active)
      else if (action.type === 'create_file') result = await this.#folders.create(connector, action)
      else if (action.type === 'call_tool') result = await this.#mcp.execute(connector, action, active)
      else if (action.type === 'send_slack_message')
        result = await this.#work.sendSlack(connector, action.body, active)
      else {
        check(action.type !== 'create_reminder', 'A reminder requires Apple Reminders.', 'denied')
        result = await this.#google.execute(connector, action, active)
      }
      this.#store.settle(proposal.id, 'succeeded')
      return result
    } catch (error) {
      this.#store.settle(proposal.id, 'failed')
      if (error instanceof ConnectorError) throw error
      throw new ConnectorError('Could not confirm the action. Check the destination before retrying.', 'provider')
    }
  }
}
