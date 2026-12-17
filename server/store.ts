import { interruptGoal } from './goals/interrupt.ts'
import { createChatMemory, memoryAccess } from './memory/schema.ts'
import { DatabaseSync } from 'node:sqlite'
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  Approval,
  Artifact,
  ArtifactRevision,
  Attachment,
  Channel,
  Comment,
  Compose,
  Entity,
  Message,
  Note,
  Preferences,
  Routine,
  Task,
  Usage,
} from '../shared/app.ts'
import type { ConnectorProposal } from '../shared/connectors.ts'
import type { ModelConfig } from '../shared/providers.ts'
import { mainId } from '../shared/app.ts'
import { DEFAULT_MODEL } from '../shared/providers.ts'
import { nextDue, allDays, defaultCheckTimes } from './time.ts'

export interface Job extends Entity {
  allowChatTools?: boolean
  /** A numbered reference is bound to a visible list before any routing. */
  taskListId?: string
  /** Only a typed desktop turn can request a conditional watch. */
  watchRequest?: boolean
  /** Server-only permission for an ordinary typed, self-contained local job. */
  directGoal?: boolean
  /** Candidate destinations from the user's current, plain desktop message. */
  pluginScope?: import('./plugin-targets.ts').PluginScope
  compose: Compose
  input?: string
  output: string
  task?: string
  routine?: string
  state: 'queued' | 'running' | 'finished' | 'stopped' | 'error'
  model: ModelConfig
  mode: 'answer' | 'artifact' | 'brief' | 'checkin' | 'action' | 'browser' | 'readBrowser' | 'session' | 'goal'
  startedAt?: number
  scheduled?: boolean
  /** Parent schedule of an automatically prepared draft. */
  scheduledBy?: string
  threadOnly?: boolean
  goalThread?: string
  version?: number
  /** File supplied for reading or conversion, pinned to the version selected at send time. */
  reference?: { id: string; version: number }
  /** Only set on approved access or explicit hand-back. */
  approvedUrl?: string
  /** Transient reading, removed from the job when work stops or resolves. */
  research?: import('../shared/browser.ts').BrowserReading
  /** Pairing scope for a phone question. Never dispatch as a desktop request. */
  phone?: { device: string; expires: number }
  /** Reviewed preferences eligible at submission. Rechecked at inference. */
  chatMemory?: string[]
  /** Capped connector data, kept only while an approved goal needs it. */
  goalRecords?: import('../shared/connectors.ts').SourceItem[]
  handoffGuard?: string
  extraContext?: string
}
export type Tables = {
  channels: Channel
  messages: Message
  tasks: Task
  routines: Routine
  notes: Note
  artifacts: Artifact
  versions: ArtifactRevision
  comments: Comment
  attachments: Attachment
  approvals: Approval
  jobs: Job
}
type Kind = keyof Tables
export class AppError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}
export function errorText(error: unknown) {
  return error instanceof Error ? error.message.slice(0, 600) : 'Something went wrong. Try again.'
}
export function entity(id: string = randomUUID(), at = Date.now()): Entity {
  return { id, createdAt: at, updatedAt: at }
}
export const short = (value: string, n = 65) => {
  const clean = value.replace(/\s+/g, ' ').trim()
  return clean.length > n ? clean.slice(0, n - 1).trimEnd() + '…' : clean
}
export function defaults(): Preferences {
  return {
    name: process.env.OPENDAWN_NAME?.trim().slice(0, 60) || 'You',
    theme: 'system',
    width: 'narrow',
    motion: 'system',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    model: DEFAULT_MODEL,
    parallelLocal: false,
    effort: 'auto',
    background: true,
    quietStart: '23:00',
    quietEnd: '07:30',
    prepare: false,
    quietFollowUp: false,
    sentMailBriefs: false,
    notifications: false,
    sounds: false,
    history: true,
    referencePast: false,
    memory: true,
    generateMemory: false,
    voice: '',
    instructions: '',
  }
}

/** Single-writer SQLite workspace. Each logical mutation is atomic and publishes one revision. */
export class Store {
  db: DatabaseSync
  private guard: DatabaseSync
  dir: string
  revision = 0
  private depth = 0
  private changed = false
  private cancelled = new Set<string>()
  onCancel: (id: string) => void = () => {}
  onChange: (frame?: Message) => void = () => {}
  constructor(dir: string) {
    this.dir = dir
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    // Keep a separate empty SQLite database locked for the process lifetime.
    // An OS lock is released even on crashes. A stale PID cannot strand the queue.
    const lock = join(dir, '.worker.sqlite')
    this.guard = new DatabaseSync(lock)
    try {
      chmodSync(lock, 0o600)
      this.guard.exec('BEGIN EXCLUSIVE')
    } catch (err) {
      this.guard.close()
      if ((err as { errcode?: number }).errcode === 5)
        throw new AppError(
          'This OpenDawn workspace is already running. Open that instance or choose another data directory.',
          409,
        )
      throw err
    }
    try {
      const file = join(dir, 'opendawn.sqlite')
      this.db = new DatabaseSync(file)
      chmodSync(file, 0o600)
      this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=4000;
      PRAGMA foreign_keys=ON;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS items(
        kind TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL CHECK(json_valid(value)),
        PRIMARY KEY(kind,id)
      );
      CREATE TABLE IF NOT EXISTS voice_messages(
        kind TEXT NOT NULL DEFAULT 'messages' CHECK(kind='messages'), message TEXT PRIMARY KEY, wav BLOB NOT NULL,
        FOREIGN KEY(kind,message) REFERENCES items(kind,id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS items_by_kind ON items(kind);
      CREATE INDEX IF NOT EXISTS jobs_by_state ON items(json_extract(value,'$.state')) WHERE kind='jobs';
      CREATE INDEX IF NOT EXISTS jobs_by_output ON items(json_extract(value,'$.output')) WHERE kind='jobs';
      CREATE TABLE IF NOT EXISTS past_chats(
        n INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE, origin TEXT NOT NULL, title TEXT NOT NULL,
        at INTEGER NOT NULL,count INTEGER NOT NULL,data TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS past_search USING fts5(title,content,tokenize='unicode61 remove_diacritics 2');
      CREATE TABLE IF NOT EXISTS app_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS file_blobs(id TEXT PRIMARY KEY, bytes BLOB NOT NULL, extracted TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS proposals(id TEXT PRIMARY KEY, signed TEXT NOT NULL);
    `)
      createChatMemory(this.db)
      this.revision = this.getMeta('revision', 0)
      if (!this.get('channels', mainId)) this.atomic(() => this.seed())
      if (!this.workspaceId) this.meta('workspaceId', randomUUID())
    } catch (err) {
      this.guard.close()
      throw err
    }
  }
  liveJobs(): Job[] {
    const rows = this.db
      .prepare(
        "SELECT value FROM items WHERE kind='jobs' AND json_extract(value,'$.state') IN ('queued','running') ORDER BY rowid",
      )
      .all()
    return rows.map((r) => JSON.parse(String(r.value)))
  }
  jobForMessage(id: string): Job | undefined {
    const row = this.db
      .prepare("SELECT value FROM items WHERE kind='jobs' AND json_extract(value,'$.output')=?")
      .get(id)
    if (row) return JSON.parse(String(row.value))
  }
  private publish(frame?: Message) {
    if (!this.changed) return
    this.revision++
    this.db.prepare("INSERT OR REPLACE INTO app_meta VALUES('revision',?)").run(JSON.stringify(this.revision))
    this.changed = false
    // Abort inference only after SQLite commits the cancellation.
    const cancelled = [...this.cancelled]
    this.cancelled.clear()
    for (const id of cancelled) this.onCancel(id)
    this.onChange(frame)
  }
  touch(frame?: Message) {
    this.changed = true
    if (!this.depth) this.publish(frame)
  }
  atomic<T>(fn: () => T): T {
    if (this.depth) return fn()
    this.db.exec('BEGIN IMMEDIATE')
    this.depth++
    let value: T
    try {
      value = fn()
      if (value instanceof Promise) throw new Error('Database transactions must be synchronous.')
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      this.changed = false
      this.cancelled.clear()
      throw error
    } finally {
      this.depth--
    }
    this.publish()
    return value
  }
  getMeta<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM app_meta WHERE key=?').get(key)
    return row ? (JSON.parse(String(row.value)) as T) : fallback
  }
  meta(key: string, value: unknown) {
    if (key === 'preferences') value = memoryAccess(this.db, value as Partial<Preferences>)
    this.db.prepare('INSERT OR REPLACE INTO app_meta VALUES(?,?)').run(key, JSON.stringify(value))
    this.touch()
  }
  get workspaceId() {
    return this.getMeta('workspaceId', '')
  }
  get settings() {
    return { ...defaults(), ...this.getMeta<Partial<Preferences>>('preferences', {}) }
  }
  all<K extends Kind>(kind: K): Tables[K][] {
    return this.db
      .prepare('SELECT value FROM items WHERE kind=? ORDER BY rowid')
      .all(kind)
      .map((row) => JSON.parse(String(row.value)))
  }
  get<K extends Kind>(kind: K, id: string): Tables[K] | undefined {
    const row = this.db.prepare('SELECT value FROM items WHERE kind=? AND id=?').get(kind, id)
    return row ? JSON.parse(String(row.value)) : undefined
  }
  need<K extends Kind>(kind: K, id: string): Tables[K] {
    const item = this.get(kind, id)
    if (!item) throw new AppError('This item no longer exists.', 404)
    return item
  }
  put<K extends Kind>(kind: K, item: Tables[K]): Tables[K] {
    if (kind === 'jobs') {
      const job = item as Job
      if (job.chatMemory && job.state !== 'queued' && job.state !== 'running')
        item = { ...item, chatMemory: undefined }
    }
    this.db
      .prepare('INSERT INTO items VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET value=excluded.value')
      .run(kind, item.id, JSON.stringify(item))
    // A single provisional reply can be streamed without reloading the entire workspace.
    // Transactions and final messages always publish a regular revision.
    const message = kind === 'messages' ? (item as Message) : undefined
    this.touch(message?.status === 'writing' ? message : undefined)
    return item
  }
  patch<K extends Kind>(kind: K, id: string, changes: Partial<Tables[K]>): Tables[K] {
    const existing = this.need(kind, id)
    const next = {
      ...existing,
      ...changes,
      id,
      createdAt: existing.createdAt,
      updatedAt: Math.max(Date.now(), existing.updatedAt + 1),
    }
    if (kind === 'tasks') {
      const task = next as Task,
        prior = existing as Task
      if (prior.finding?.managed && !('finding' in changes)) task.finding = { ...prior.finding, managed: false }
      if (task.status === 'done')
        task.resolvedAt = prior.status === 'done' ? (prior.resolvedAt ?? prior.updatedAt) : Date.now()
      else if (task.status !== 'archived') delete task.resolvedAt
    }
    return this.put(kind, next)
  }
  remove(kind: Kind, id: string) {
    this.db.prepare('DELETE FROM items WHERE kind=? AND id=?').run(kind, id)
    if (kind === 'attachments') this.db.prepare('DELETE FROM file_blobs WHERE id=?').run(id)
    if (kind === 'approvals') this.db.prepare('DELETE FROM proposals WHERE id=?').run(id)
    this.touch()
  }
  removeWhere<K extends Kind>(kind: K, predicate: (item: Tables[K]) => boolean) {
    for (const item of this.all(kind)) if (predicate(item)) this.remove(kind, item.id)
  }
  putProposal(id: string, proposal: ConnectorProposal) {
    this.db.prepare('INSERT OR REPLACE INTO proposals VALUES(?,?)').run(id, JSON.stringify(proposal))
  }
  proposal(id: string): ConnectorProposal {
    const row = this.db.prepare('SELECT signed FROM proposals WHERE id=?').get(id)
    if (!row) throw new AppError('This action is no longer available.', 409)
    return JSON.parse(String(row.signed))
  }
  addMessage(fields: Pick<Message, 'channel' | 'role' | 'text'> & Partial<Message>) {
    return this.put('messages', { ...entity(), status: 'done', ...fields })
  }
  step(id: string | undefined, text: string, patch: Partial<Task> = {}) {
    if (!id) return
    const task = this.need('tasks', id)
    const steps = [...task.steps, { text, at: Date.now() }].slice(-100)
    return this.patch('tasks', id, { summary: text, steps, ...patch })
  }
  reviewStatus(task?: string) {
    if (!task) return
    const open = this.all('approvals').filter((a) => a.task === task)
    if (open.some((a) => a.state === 'pending' || a.state === 'running')) return 'input' as const
    if (open.some((a) => a.state === 'later')) return 'later' as const
  }
  stopJob(j: Job) {
    if (j.state !== 'running' && j.state !== 'queued') return
    this.atomic(() => {
      this.cancelled.add(j.id)
      if (j.mode === 'goal' && interruptGoal(this, j, 'Paused. You can resume from the unfinished step.')) return
      this.patch('jobs', j.id, { state: 'stopped', extraContext: undefined, research: undefined })
      this.patch('messages', j.output, { status: 'stopped', activity: undefined })
      this.step(j.task, 'Stopped', { status: this.reviewStatus(j.task) || 'stopped' })
    })
  }
  stopScheduled(id?: string) {
    this.atomic(() => {
      for (const j of this.liveJobs()) {
        if (id ? j.routine === id || j.scheduledBy === id : j.scheduled) this.stopJob(j)
      }
    })
  }
  countUsage(model: ModelConfig, input: number, output: number, ms: number) {
    const usage = this.getMeta<Record<string, Usage>>('usage', {})
    const key = model.provider + '/' + (model.model || 'default')
    const u = (usage[key] ||= { requests: 0, inputCharacters: 0, outputCharacters: 0, duration: 0 })
    u.requests++
    u.inputCharacters += input
    u.outputCharacters += output
    u.duration += ms
    this.meta('usage', usage)
  }
  recover() {
    this.atomic(() => {
      // Never retry a side effect if the process died between provider receipt and persistence.
      for (const a of this.all('approvals'))
        if (a.state === 'running') {
          const error = 'The app stopped during this action. Check its destination before trying again.'
          this.patch('approvals', a.id, { state: 'failed', error })
          this.step(a.task, error, { status: 'failed' })
        }
      for (const j of this.liveJobs())
        if (j.state === 'running') {
          if (j.mode === 'goal') {
            const local = j.model.provider === 'ollama' || j.model.provider === 'openai'
            if (
              interruptGoal(
                this,
                j,
                local
                  ? 'Resuming the unfinished step after restart.'
                  : 'An online request was interrupted. Check your usage before resuming.',
                local,
              )
            )
              continue
          }
          if (j.mode !== 'readBrowser' && (j.model.provider === 'ollama' || j.model.provider === 'openai')) {
            this.patch('jobs', j.id, { state: 'queued' })
            this.patch('messages', j.output, { status: 'queued', text: '', activity: 'Resuming' })
            this.step(j.task, 'Resuming after restart', { status: 'queued' })
          } else {
            this.patch('jobs', j.id, { state: 'stopped', research: undefined })
            this.patch('messages', j.output, {
              status: 'stopped',
              activity: undefined,
              error: j.research
                ? 'The server restarted. Choose web results again to continue.'
                : j.mode === 'readBrowser'
                  ? 'The browser session ended. Request a fresh visit to continue.'
                  : 'The local server restarted. Retry to continue.',
            })
            this.step(j.task, 'Stopped after restart', { status: 'stopped' })
          }
        }
    })
  }
  seed() {
    this.meta('workspaceId', randomUUID())
    const settings = this.settings
    this.meta('preferences', settings)
    this.put('channels', {
      ...entity(mainId),
      title: 'Everything',
      kind: 'main',
      icon: 'hash',
      color: 'orange',
      instructions: '',
      pinned: false,
      archived: false,
      lastRead: Date.now(),
    })
    const builtins: Pick<Routine, 'kind' | 'title' | 'prompt' | 'schedule'>[] = [
      {
        kind: 'brief',
        title: 'Morning brief',
        prompt:
          'Summarize my day and the decisions that need my attention. Include upcoming meetings and tasks waiting for me.',
        schedule: { type: 'weekly', days: allDays, time: '07:30' },
      },
      {
        kind: 'checkin',
        title: 'Check-in',
        prompt: 'Look for important changes in connected apps. Only interrupt me if something needs my attention.',
        schedule: { type: 'checkin', times: defaultCheckTimes },
      },
    ]
    for (const r of builtins)
      this.put('routines', {
        ...entity(r.kind),
        ...r,
        next: nextDue(r.schedule, settings.timezone),
        channel: mainId,
        enabled: true,
      })
    const who = settings.name === 'You' ? '' : ' ' + settings.name.split(' ')[0]
    this.addMessage({
      channel: mainId,
      role: 'assistant',
      introduction: true,
      compactText:
        'Hi' +
        who +
        ', welcome! I can help with everyday questions, tasks, files and code. You can review my work as we go.',
      text:
        'Hi' +
        who +
        ', welcome! This is our first day working together. I can help with everyday questions, keep track of your tasks and work with your files and code. I’ll bring you updates, check with you before taking action, and let you know when something needs your attention. Tell me what works for you as we go.',
    })
    this.addMessage({
      channel: mainId,
      role: 'assistant',
      onboarding: true,
      compactText:
        'I’ll prepare your morning brief at 7:30 AM using your tasks and local inbox. Here’s one of three ideas to get us started.',
      text: 'I’ll have a morning brief for you at 7:30 AM. I can start with your tasks and anything you add to your local inbox. If you connect mail or a calendar, I’ll also look for meetings to prepare for and messages that need a reply.\n\nYou can hand me a job here and come back to it later. I’ll keep working while this app is running on your computer.\n\nI’ve put three ideas in Tasks. Here’s one to get us started.',
    })
    const suggestions = [
      [
        'Plan my day',
        'Start with a short brief of your schedule and open tasks.',
        'Give me a morning brief of my schedule and open tasks.',
      ],
      [
        'Set up a weekly review',
        'Bring open commitments together every Friday.',
        'Every Friday at 3 pm, list my open tasks and summarize what I finished this week.',
      ],
      [
        'Make a project tracker',
        'Create a sheet to track next steps, owners and deadlines.',
        'Create a practical project tracker spreadsheet with columns for project, owner, next step, due date, status and notes.',
      ],
    ]
    for (const [i, [title, summary, prompt]] of suggestions.entries()) {
      const task = this.put('tasks', {
        ...entity(),
        channel: mainId,
        title,
        prompt,
        status: 'suggested',
        priority: false,
        summary,
        steps: [],
      })
      if (i === 0) this.addMessage({ channel: mainId, role: 'assistant', text: '', suggestion: task.id })
    }
  }
  reset(afterSeed?: () => void) {
    this.atomic(() => {
      this.db.exec(
        "DELETE FROM items; DELETE FROM past_search; DELETE FROM past_chats; DELETE FROM file_blobs; DELETE FROM proposals; DELETE FROM app_meta WHERE key != 'revision';",
      )
      this.seed()
      afterSeed?.()
    })
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  }
  close() {
    try {
      if (this.db.isOpen) this.db.close()
    } finally {
      if (this.guard.isOpen) this.guard.close()
    }
  }
}
