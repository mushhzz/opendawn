import type { ModelConfig } from './providers.ts'
import type { Connector, ConnectorOptions, SourceItem, ConnectorAction, ActionResult } from './connectors.ts'
import type { BrowserStatus } from './browser.ts'
import type { ToolLinks } from './tools.ts'

export type Theme = 'system' | 'light' | 'dark'
export type Effort = 'auto' | 'quick' | 'thorough'
export interface Preferences {
  name: string
  theme: Theme
  width: 'narrow' | 'medium' | 'wide'
  motion: 'system' | 'reduced'
  timezone: string
  model: ModelConfig
  /** Permit two independent local requests when the model server supports it. */
  parallelLocal?: boolean
  effort: Effort
  background: boolean
  quietStart: string
  quietEnd: string
  prepare: boolean
  quietFollowUp?: boolean
  sentMailBriefs?: boolean
  notifications: boolean
  sounds: boolean
  history: boolean
  referencePast?: boolean
  memory: boolean
  /** Review new local chat preferences before using them in their source channel. */
  generateMemory?: boolean
  voice: string
  instructions: string
}

export interface Entity {
  id: string
  createdAt: number
  updatedAt: number
}
export type ChannelIcon =
  'hash' | 'work' | 'home' | 'mail' | 'travel' | 'code' | 'projects' | 'ideas' | 'book' | 'music' | 'star' | 'leaf'
export type ChannelColor =
  'orange' | 'pink' | 'green' | 'blue' | 'purple' | 'yellow' | 'gray' | 'teal' | 'rose' | 'peach'
export interface Channel extends Entity {
  title: string
  kind: 'main' | 'group' | 'channel' | 'session'
  icon: ChannelIcon
  color: ChannelColor
  parent?: string
  instructions: string
  pinned: boolean
  archived: boolean
  lastRead: number
}
export interface Note extends Entity {
  kind: 'rule' | 'memory' | 'skill'
  enforce?: boolean
  title: string
  body: string
  enabled: boolean
}
export interface Attachment extends Entity {
  name: string
  type: string
  size: number
  image: boolean
  preview: string
  warning?: string
}
export type Citation = Pick<
  SourceItem,
  'id' | 'kind' | 'title' | 'url' | 'date' | 'source' | 'from' | 'connectorId' | 'snippet'
>
export interface BriefItem {
  title: string
  detail: string
  /** One-based number in the message's immutable sources list. */
  source?: number
  message?: string
  task?: string
  /** Only offer a shortcut for the exact suggestion described in this brief. */
  taskUpdatedAt?: number
  status?: TaskStatus
}
export const taskViews = ['open', 'suggested', 'important', 'review', 'later', 'done', 'today', 'overdue'] as const
export type TaskView = (typeof taskViews)[number]
export interface TaskList {
  view: TaskView
  rows: Pick<Task, 'id' | 'updatedAt'>[]
  offset: number
  total: number
  digest: string
}
export type FindingKind = 'blocked' | 'decision' | 'request' | 'commitment' | 'waiting' | 'prepare'
/** Local, read-only evidence behind a task. The prompt used to start it is set by the server. */
export interface Finding {
  kind: FindingKind
  sources: Citation[]
  /** Parallel to sources. Hashes are used to recheck the exact grouped records. */
  evidence?: { thread: string; revision: string; outgoing?: boolean }[]
  /** Only a scheduled brief or check-in can consume this opt-in preparation. */
  prepareOnCheck?: boolean
  /** Unclassified changes must be checked before acting on the original request. */
  needsCheck?: { source: Citation; thread: string }
  /** Account-scoped hashes let later replies update a suggestion in place. */
  threads: string[]
  observedAt: number
  revision: string
  managed: boolean
}
export interface EvidenceChange {
  at: number
  settled: boolean
  sources: Citation[]
  /** Same order as sources. No provider identifiers are accepted from chat. */
  threads: string[]
  /** Newest messages with indistinguishable ordering, keyed by thread hash. */
  conflicts?: string[]
  outgoing?: boolean
  sent?: string[]
}
export type NextStep = 'decision' | 'clarify' | 'confirm' | 'arrange' | 'reply' | 'settled'
/** Local evidence for the owner. Never included as prose in another writer's prompt. */
export interface Coordination {
  checkedAt: number
  next: NextStep
  related: { sourceId: string; quote: string; needs?: 'confirm' | 'arrange' | 'clarify' | 'update' }[]
}
export type ChatLink =
  | import('./workflows.ts').WorkflowLink
  | import('./projects.ts').ProjectHandoffLink
  | { type: 'web'; query: string; request: string }
  | { type: 'invoices' }
  | { type: 'quickbooks' }
  | { type: 'docusign' }
  | { type: 'inbox' }
  | { type: 'tasks'; tab?: 'Scheduled' }
  | { type: 'session'; id: string }
  | { type: 'newSession'; title?: string }
  | { type: 'import' }
  | { type: 'past' }
  | { type: 'memory' }
  | { type: 'plugins'; id?: string; title?: string }
export type MessageStatus = 'queued' | 'writing' | 'done' | 'error' | 'stopped'
export type FollowCheck = {
  id: string
  at: number
  kind: 'message' | 'promise' | 'gmail'
  status: 'waiting' | 'shown' | 'unavailable' | 'activity' | 'closed'
}
export interface Message extends Entity, ToolLinks {
  channel: string
  task?: string
  role: 'user' | 'assistant' | 'notice'
  text: string
  status: MessageStatus
  activity?: string
  error?: string
  quote?: string
  attachments?: string[]
  /** Playback metadata for a local voice message. Audio is never part of a model request. */
  voice?: { durationMs: number; peaks: number[] }
  artifact?: string
  approval?: string
  /** Proposed text for a verified watch result. A desktop gesture is required to prepare a review. */
  watchDraft?: string
  link?: ChatLink
  /** User requested an app navigation or project handoff in plain language. */
  command?: boolean
  suggestion?: string
  routine?: string
  browser?: string
  browserTitle?: string
  /** Research initiated from search results. It has no live browser session. */
  searchReading?: boolean
  browserSession?: string
  plan?: string[]
  /** Stable numbered positions. A removed task leaves a gap in this list. */
  taskList?: TaskList
  /** Replies to list items can refer back to the same numbered rows. */
  taskListOrigin?: string
  /** Render the saved evidence only while this exact row is still available. */
  taskFocus?: Pick<Task, 'id' | 'updatedAt'> & { position: number }
  /** The assistant explicitly offered to prepare this exact focused task. */
  taskStartOffered?: true
  goal?: import('./goals.ts').GoalCard
  webSources?: { title: string; url: string }[]
  sourceWarning?: string
  projectReview?: string
  sources?: Citation[]
  past?: import('./past.ts').PastRef[]
  brief?: {
    calendar: string
    items: BriefItem[]
    intro?: string
    more?: string[]
    /** Previously observed tasks. Never treat their citations as fresh evidence. */
    earlier?: TaskList['rows']
  }
  choices?: string[]
  chooseMeeting?: boolean
  followUps?: { task?: string; approval?: string }[]
  /** The check is kept on the original message. Only references enter a brief. */
  followCheck?: FollowCheck
  quietLinks?: { message: string; check: string }[]
  reactions?: string[]
  saved?: boolean
  edited?: boolean
  introduction?: boolean
  onboarding?: boolean
  compactText?: string
  /** Memory commands and suggestion turns stay outside conversational recall. */
  memoryControl?: boolean
  reminderPrompt?: string
  intervalPrompt?: string
  model?: ModelConfig
  /** Task-internal discussion is only visible in the task thread. */
  internal?: boolean
}
export function canFollowMessage(m: Message) {
  return (
    !m.approval &&
    !m.task &&
    !m.command &&
    !m.goal &&
    !m.browser &&
    !m.routine &&
    !m.artifact &&
    !m.memoryControl &&
    !m.introduction &&
    !m.suggestion &&
    !m.brief &&
    !m.past &&
    !m.link &&
    !m.quietLinks &&
    !m.followUps &&
    !m.internal &&
    m.status === 'done' &&
    (m.role === 'user' || m.role === 'assistant') &&
    !!m.text.trim()
  )
}
export const artifactKinds = [
  'document',
  'page',
  'sheet',
  'slides',
  'data',
  'design',
  'motion',
  'whiteboard',
] as const
export type ArtifactKind = (typeof artifactKinds)[number]
export const artifactLabels: Record<ArtifactKind, string> = {
  document: 'Document',
  page: 'Web page',
  sheet: 'Sheet',
  slides: 'Presentation',
  data: 'Data',
  design: 'Design',
  motion: 'Motion',
  whiteboard: 'Whiteboard',
}
export interface Artifact extends Entity {
  channel: string
  webReview?: { version: number; note: string }
  webSources?: { title: string; url: string }[]
  sources?: Citation[]
  task?: string
  kind: ArtifactKind
  title: string
  preview: string
  thumbnail?: { cells: string[][] } | { heading: string; subtitle: string }
  chart?: { style: 'Bar' | 'Line' | 'Donut'; series?: string }
  version: number
  pinned: boolean
  openedAt?: number
}
export interface ArtifactRevision extends Entity {
  artifact: string
  version: number
  body: string
  by: 'you' | 'opendawn'
}
export interface Comment extends Entity {
  artifact: string
  text: string
  resolved: boolean
}

export type TaskStatus =
  'suggested' | 'later' | 'queued' | 'working' | 'input' | 'review' | 'done' | 'archived' | 'failed' | 'stopped'
export const taskLabels: Record<TaskStatus, string> = {
  suggested: 'Suggested',
  later: 'Up next',
  queued: 'Queued',
  working: 'Working',
  input: 'Needs input',
  review: 'Ready for review',
  done: 'Resolved',
  archived: 'Archived',
  failed: 'Failed',
  stopped: 'Stopped',
}
export interface Task extends Entity {
  channel: string
  /** Original user message shared by the related parts of a single request. */
  objective?: string
  /** Stable chat card shared by this goal’s state transitions. */
  goal?: string
  title: string
  prompt: string
  status: TaskStatus
  /** Recorded on the transition to Resolved. Renaming or moving a task keeps this date. */
  resolvedAt?: number
  finding?: Finding
  coordination?: Coordination
  /** Context explicitly supplied in a personal task update. */
  userNote?: string
  /** A local task deadline. A date without a time remains a date in the workspace zone. */
  due?: string
  priority: boolean
  summary: string
  artifact?: string
  kind?: ArtifactKind
  routine?: string
  sourceId?: string
  steps: { text: string; at: number }[]
  attachments?: string[]
}
/** A shortcut can start only the original suggestion, with no intervening mail to check. */
export function hasStartSource(t: Task): t is Task & { finding: Finding; sourceId: string } {
  return !!t.sourceId && !!t.finding && !t.finding.needsCheck && t.finding.sources[0]?.id === t.sourceId
}
export type Schedule =
  | { type: 'once'; at: number }
  | { type: 'weekly'; days: number[]; time: string }
  | { type: 'interval'; minutes: number; days?: number[]; window?: { start: string; end: string } }
  | { type: 'monthly'; day: number | 'last'; time: string }
  | { type: 'fortnightly'; date: string; time: string }
  | { type: 'checkin'; times: string[] }
export interface Routine extends Entity {
  channel: string
  title: string
  prompt: string
  kind: 'reminder' | 'routine' | 'brief' | 'checkin'
  schedule: Schedule
  enabled: boolean
  next: number | null
  last?: number
  deletedAt?: number
}
export type ReviewAction =
  | ConnectorAction
  | { type: 'open_browser'; url: string }
  | { type: 'draft_email'; to: string[]; subject: string; body: string; cc?: string[]; replyBlocked?: string }
export interface Approval extends Entity {
  channel: string
  task?: string
  title: string
  action: ReviewAction
  preview: string
  state: 'pending' | 'later' | 'declined' | 'running' | 'approved' | 'failed'
  /** A later message can invalidate a proposal. It never overwrites the user's edits. */
  evidenceChange?: EvidenceChange
  /** Latest incoming date observed per account-scoped thread hash. */
  checkedThrough?: Record<string, number>
  /** Distinct message hashes at the same provider timestamp. */
  checkedIds?: Record<string, string[]>
  /** Revisions already reviewed, available when a second conversation changes. */
  reviewedEvidence?: EvidenceChange
  result?: ActionResult
  error?: string
}
export interface Usage {
  requests: number
  inputCharacters: number
  outputCharacters: number
  duration: number
}
export interface Workspace {
  revision: number
  settings: Preferences
  pastCount?: number
  channels: Channel[]
  messages: Message[]
  tasks: Task[]
  routines: Routine[]
  notes: Note[]
  artifacts: Artifact[]
  attachments: Attachment[]
  approvals: Approval[]
  connectors: Connector[]
  options: ConnectorOptions
  browser: BrowserStatus
  voiceReady: boolean
  usage: Record<string, Usage>
}
export interface Compose {
  text: string
  /** Set by the ordinary text editor only. Consumed by the desktop route. */
  typed?: true
  past?: string
  channel: string
  task?: string
  attachments?: string[]
  quote?: string
  kind?: ArtifactKind
  artifact?: string
  skill?: string
  sourceId?: string
  browser?: boolean
  browserSession?: string
  /** One-use server-held excerpts, with the destination shown at review time. */
  research?: string
  researchModel?: ModelConfig
  /** Model shown to the owner before sharing a finished goal in a reply. */
  goalModel?: ModelConfig
  researchOutput?: 'document' | 'slides' | 'chat'
  /** Confirmation of a user-edited message to an existing local session. */
  handoff?: { message: string; guard: string }
  idempotencyKey?: string
  intent?: 'chat' | 'task' | 'goal' | 'brief' | 'browser' | 'email' | 'event' | 'file'
}

export function isRunning(status: string) {
  return status === 'queued' || status === 'writing' || status === 'working'
}
export const mainId = 'everything'
export const accents: Record<ChannelColor, string> = {
  pink: '#ee7fac',
  rose: '#ebcccc',
  peach: '#ebc9b7',
  orange: '#f18a59',
  yellow: '#e49c06',
  green: '#53c556',
  teal: '#2bc6a5',
  gray: '#c5d3e0',
  blue: '#6aabf1',
  purple: '#a89af0',
}
export const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
function dayNames(days: number[]) {
  if (days.length === 7) return 'Daily'
  const set = days.slice().sort().join()
  if (set === '1,2,3,4,5') return 'Weekdays'
  if (set === '0,6') return 'Weekends'
  return days.length === 1 ? weekdays[days[0]] + 's' : days.map((d) => weekdays[d].slice(0, 3)).join(', ')
}
export function scheduleText(schedule: Schedule, zone?: string): string {
  const time = (str: string) => {
    const [h, m] = str.split(':').map(Number)
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
  }
  switch (schedule.type) {
    case 'once':
      return new Date(schedule.at).toLocaleString('en-US', {
        timeZone: zone,
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    case 'monthly':
      return (
        (schedule.day === 'last' ? 'Last day of each month' : 'Monthly on day ' + schedule.day) +
        ' at ' +
        time(schedule.time)
      )
    case 'fortnightly':
      return (
        'Every other ' + weekdays[new Date(schedule.date + 'T00:00Z').getUTCDay()] + ' at ' + time(schedule.time)
      )
    case 'interval': {
      const repeat =
        schedule.minutes === 1
          ? 'Every minute'
          : schedule.minutes % 60
            ? `Every ${schedule.minutes} minutes`
            : schedule.minutes === 60
              ? 'Hourly'
              : `Every ${schedule.minutes / 60} hours`
      const { window, days } = schedule
      const span = window
        ? time(window.start) + '–' + time(window.end) + (window.end < window.start ? ' next day' : '')
        : ''
      return [repeat, days && dayNames(days), span].filter(Boolean).join(' · ')
    }
    case 'checkin':
      return `${schedule.times.length} times a day`
    case 'weekly':
      return dayNames(schedule.days) + ' at ' + time(schedule.time)
  }
}

/** A date-only deadline should never move a day when the workspace changes zone. */
export function taskDeadline(due: string, zone: string) {
  const timed = due.includes('T')
  const stamp = Date.parse(due)
  if (!Number.isFinite(stamp)) return due
  return new Date(stamp).toLocaleString('en-AU', {
    timeZone: timed ? zone : 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(timed && { hour: 'numeric', minute: '2-digit' }),
  })
}
