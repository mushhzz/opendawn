/** Public configuration and request types. Connector credentials are write-only. */
export const workServices = ['github', 'slack', 'notion', 'hubspot', 'calendly'] as const
export type WorkService = (typeof workServices)[number]
export type ConnectorKind = 'folder' | 'google' | 'mcp' | 'apple' | 'microsoft' | WorkService
export type SourceKind = 'mail' | 'event' | 'file' | 'tool' | 'reminder' | 'issue' | 'chat' | 'page' | 'record'
/** A single repository, channel, page, CRM record or Calendly host. The credential is write-only. */
export type WorkInput = {
  service: WorkService
  target: string
  token?: string
  briefs: boolean
}

export function workService(kind: string): kind is WorkService {
  return workServices.some((service) => service === kind)
}

export type WorkAccess = 'public' | 'private' | 'company' | 'deal'
export interface WorkSignIn {
  handle: string
  url: string
  expiresAt: number
}
export interface WorkChoice {
  id: string
  label: string
}
export interface SlackPosting {
  sender: string
  channel: string
  visibility: 'Public' | 'Private'
  shared: boolean
}
export type WorkSignInStatus =
  | { status: 'waiting' }
  | { status: 'ready'; account: string; choices: WorkChoice[]; more: boolean; truncated: boolean }

export function workCallback(service: WorkService, port: number) {
  return 'http://localhost:' + port + '/api/connectors/work/' + service + '/callback'
}

export type MicrosoftAccess = { services: ('mail' | 'event')[]; briefs: boolean }
export interface MicrosoftSignIn {
  handle: string
  url: string
  code: string
  wait: number
  expiresAt: number
}
export type MicrosoftStatus = { status: 'waiting'; wait: number } | { status: 'ready'; account: string }

export type AppleService = 'calendar' | 'reminders'
export function applePrivacyPath(service: AppleService) {
  return 'System Settings → Privacy & Security → ' + (service === 'calendar' ? 'Calendars' : 'Reminders')
}

/** Only returned by an eligible source detail in a live, confirmed Mac session. */
export interface AppleChangeOptions {
  revision: string
  timeZone: string
  start?: string
  end?: string
  due?: string
}
export type AppleChangeRequest = { sourceId: string; revision: string } & (
  { operation: 'reschedule'; next: string } | { operation: 'delete' }
)
export interface AppleChangeReview {
  id: string
  service: AppleService
  operation: AppleChangeRequest['operation']
  expiresAt: number
  before: string
  after: string
}
export type GoogleService = 'gmail' | 'calendar' | 'drive'
export type GoogleAccess = {
  services: GoogleService[]
  sendMail?: boolean
  createEvents?: boolean
  /** A separate, manual Inbox review. Never a model action or implicit send permission. */
  modifyInbox?: boolean
}
export type ActionKind = ConnectorAction['type']

export type GmailInboxRequest =
  { operation: 'archive'; sourceId: string } | { operation: 'restore'; sourceId: string; receipt: string }

/** Keep this signed object on the server. Only the review id, operation, title and preview go to the UI. */
export interface GmailInboxProposal {
  id: string
  createdAt: string
  title: string
  preview: string
  signature: string
  action: {
    type: 'gmail_inbox'
    operation: GmailInboxRequest['operation']
    connectorId: string
    sourceId: string
    historyId: string
  }
}

export interface GmailInboxResult {
  message: string
  /** Server-only authorization to propose restoring an unchanged message after its confirmed archive. */
  receipt?: string
}

export interface Connector {
  id: string
  kind: ConnectorKind
  /** A user-facing connection label. */
  name: string
  createdAt: string
  /** Only returned for local folders. */
  path?: string
  builtin?: 'inbox' | 'examples'
  /** Origin only. An MCP endpoint can contain sensitive paths or query parameters. */
  origin?: string
  transport?: 'http' | 'stdio'
  /** Hosted tool sign-in only. Credentials stay in the connector store. */
  oauth?: boolean
  google?: GoogleAccess
  /** Public target identifier and a separate grant for automatic check-ins. */
  work?: { target: string; briefs: boolean; slackPosting?: SlackPosting }
  /** Each service requires a separate, explicit opt-in in the native app. */
  apple?: AppleService
  /** Live status only, never stored as an authorization. */
  appleStatus?: 'connected' | 'offline' | 'denied'
  /** The pinned Mac default calendar/list while one-at-a-time creation is enabled. */
  appleDestination?: string
  /** Sources available for search and proactive checks. */
  sources: SourceKind[]
  /** Only the listed actions can be proposed. */
  actions: ActionKind[]
  tools?: McpTool[]
}

export interface ConnectorOptions {
  /** A matching native Mac app is attached. Only that app can connect Apple sources. */
  appleAvailable?: boolean
  inboxPath: string
  examplesPath: string
  /** Set OPENDAWN_GOOGLE_CLIENT_ID and OPENDAWN_GOOGLE_CLIENT_SECRET for desktop OAuth. */
  googleConfigured: boolean
  /** A validated Microsoft Entra public-client registration is configured by the operator. */
  microsoftConfigured?: boolean
  /** Only service names are public. The operator's OAuth credentials stay on the server. */
  workOAuth?: WorkService[]
  /** An operator allowlist limits which remote MCP origins users can trust. */
  mcpOrigins: string[]
  mcpRestricted?: boolean
  folderExtensions: string[]
  /** New files can only be created in text-based formats. */
  writableExtensions: string[]
}

export interface McpInput {
  name: string
  url: string
  /** Trust for this endpoint only, never a global allowlist edit. */
  trustedOrigin?: string
  /** Optional. Write-only. */
  token?: string
}

export interface McpTool {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

/** Digests only. A changed first page can contain backdated arrivals even
 * when the newest message itself has not changed. */
export interface MailBoundary {
  first: string
  fingerprint: string
  limit: number
}

export interface SearchOptions {
  /** Local brief opt-in for recent Gmail sent snippets. */
  includeSent?: boolean
  /** Server-only paging for one background mailbox. Never accepted by the source search route. */
  mailPage?: {
    cursor?: string
    stop?: MailBoundary
    /** Keep some unchanged context for open suggestions and new replies. */
    keep: number
    /** An existing suggestion's signed inbound source. Never part of a saved cursor. */
    recheck?: string
    /** Recheck a local opt-in before queued metadata reads. */
    allowed?: () => boolean
  }
  /** Exclude sources that did not opt into briefs and background work. */
  background?: boolean
  /** Restrict a service-specific request to that provider. */
  provider?: ConnectorKind
  /** A type-specific HubSpot request skips the other type before any provider call. */
  hubspotType?: 'company' | 'deal'
  connectorId?: string
  kind?: SourceKind
  /** Inclusive lower bound, exclusive upper bound. Use ISO dates or timestamps with offset. */
  from?: string
  until?: string
  /** IANA zone for floating events or date-only bounds. Default is the machine's zone. */
  timeZone?: string
  /** 1..100, default 24. */
  limit?: number
  signal?: AbortSignal
}

export interface SourceItem {
  /** Stable opaque id, suitable for passing back to detail(). */
  id: string
  connectorId: string
  source: string
  kind: SourceKind
  title: string
  snippet: string
  /** Creation, modification or email receipt time. For events this is the start. */
  date: string
  /** Only safe HTTPS provider permalinks. Local files open with detail(). */
  url?: string
  /** Plain text, returned by detail(). */
  body?: string
  /** Relative path for local documents. */
  path?: string
  from?: string
  to?: string[]
  unread?: boolean
  /** Provider conversation reference. Only meaningful within one connector. */
  threadId?: string
  sentByMe?: boolean
  promotion?: boolean
  /** Gmail message membership at the time of this read. Other sources omit it. */
  inInbox?: boolean
  start?: string
  /** Exclusive end. All-day events use YYYY-MM-DD for start and end. */
  end?: string
  allDay?: boolean
  /** Due date or timestamp. Incomplete reminders may have no due date. */
  due?: string
  /** Calendar or reminder list name. */
  list?: string
  location?: string
  attendees?: string[]
  appleChange?: AppleChangeOptions
  tool?: McpTool
}

export interface SearchResult {
  items: SourceItem[]
  errors: { connectorId: string; message: string }[]
  /** Some results were omitted by the result count or resource limits. */
  truncated: boolean
  /** Only present on a scoped background mail page. Never a URL or a source id. */
  mailPage?: { head?: MailBoundary; next?: string; limited?: boolean }
}

/** Issued from a full Gmail read. The signed source identifies one message in one account.
 * RFC headers stay on the server and are read again before sending. */
export interface GmailReply {
  sourceId: string
  account: string
  threadId: string
  receivedAt: string
  revision: string
}

export type ConnectorAction =
  | {
      type: 'create_reminder'
      connectorId: string
      title: string
      /** An ISO date, an instant with explicit offset, or no due date. */
      due?: string
      timeZone?: string
      notes?: string
    }
  | { type: 'create_file'; connectorId: string; filename: string; content: string }
  | {
      type: 'send_email'
      connectorId: string
      to: string[]
      subject: string
      body: string
      cc?: string[]
      reply?: GmailReply
    }
  | { type: 'send_slack_message'; connectorId: string; body: string }
  | {
      type: 'create_event'
      connectorId: string
      title: string
      /** ISO timestamps with explicit offsets. Use YYYY-MM-DD for all-day events. */
      start: string
      end: string
      timeZone?: string
      description?: string
      location?: string
      /** Google emails invitations when attendees are specified. */
      attendees?: string[]
    }
  | { type: 'call_tool'; connectorId: string; tool: string; args: Record<string, unknown> }

export interface ConnectorProposal {
  id: string
  /** Short headline, e.g. "Send email from alex@example.org". */
  title: string
  /** Full plain text for human review. Display as plain text, never raw HTML. */
  preview: string
  /** Normalized, server-authenticated payload. */
  action: ConnectorAction
  createdAt: string
  /** Private binding to the current Mac creation permission. Never included in the public review card. */
  appleGrant?: string
  /** Tamper check. Only pass the server-stored proposal to executeApproved(). */
  signature: string
}

export interface ActionResult {
  /** Provider-confirmed success or a successfully written local file only. */
  message: string
  id?: string
  url?: string
  /** Bounded, untrusted text from an MCP server. */
  output?: string
}
