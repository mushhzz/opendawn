import { createHash } from 'node:crypto'
import { marked, type MarkedToken, type Token, type Tokens } from 'marked'
import type { Artifact, Message, Task } from '../../shared/app.ts'
import { goalPhase, stepTitle } from '../../shared/goals.ts'
import { calculations } from '../../shared/cells.ts'
import { csvRows } from '../../shared/formats.ts'
import type {
  PhoneFeed,
  PhoneProgress,
  PhoneResult,
  PhoneResultChoice,
  PhoneReview,
  PhoneWork,
} from '../../shared/companion.ts'
import { short, type Job, type Store } from '../store.ts'
import type { Registration } from './access.ts'

export type ResultGrant = PhoneReview['choice'] & { key: string; source: string }

export function privateMessage(m: Message, reviewed?: 'mail') {
  return Boolean(
    m.internal ||
    m.link ||
    m.command ||
    m.suggestion ||
    m.past ||
    (m.approval && reviewed !== 'mail') ||
    m.browser ||
    m.browserSession ||
    m.searchReading ||
    m.projectReview ||
    m.voice ||
    m.attachments?.length ||
    m.webSources?.length ||
    m.sources?.length ||
    m.toolResults?.length ||
    m.sourceWarning ||
    m.memoryControl ||
    m.quote ||
    m.followUps?.length ||
    m.routine ||
    m.brief ||
    m.introduction ||
    m.onboarding,
  )
}

export function privateJob(j: Job, reviewed?: 'mail') {
  const c = j.compose
  return Boolean(
    j.threadOnly ||
    j.goalThread ||
    j.approvedUrl ||
    j.research ||
    j.pluginScope ||
    j.watchRequest ||
    j.goalRecords?.length ||
    j.extraContext ||
    j.reference ||
    j.routine ||
    j.handoffGuard ||
    j.scheduled ||
    j.phone ||
    c.attachments?.length ||
    c.research ||
    c.handoff ||
    c.skill ||
    c.past ||
    c.quote ||
    c.browser ||
    c.browserSession ||
    c.sourceId ||
    (c.intent === 'email' && reviewed !== 'mail') ||
    c.intent === 'event',
  )
}

function visibleTask(task: Task | undefined, channel: string): task is Task {
  return Boolean(task && task.channel === channel && !['suggested', 'archived'].includes(task.status))
}

/** Validate both sides of the job, message and task links. For a goal that
 * uses private material, even the title and current stage stay on the desktop. */
function goalInfo(s: Store, channel: string, m: Message) {
  const card = m.goal
  if (
    !card ||
    !Object.hasOwn(goalPhase, card.phase) ||
    !Array.isArray(card.steps) ||
    card.steps.length > 9 ||
    !m.task ||
    m.role !== 'assistant' ||
    m.internal ||
    m.channel !== channel ||
    m.approval ||
    m.projectReview ||
    m.link ||
    m.command ||
    m.memoryControl ||
    m.onboarding ||
    m.introduction ||
    m.suggestion
  )
    return
  const task = s.get('tasks', m.task)
  const job = s.jobForMessage(m.id)
  if (
    !visibleTask(task, channel) ||
    task.goal !== m.id ||
    !job ||
    job.mode !== 'goal' ||
    job.output !== m.id ||
    job.task !== task.id ||
    job.threadOnly ||
    job.compose.channel !== channel ||
    !job.input
  )
    return
  const input = s.get('messages', job.input)
  if (!input || input.role !== 'user' || input.internal || input.channel !== channel || input.task !== task.id)
    return
  const sensitive = Boolean(
    card.phase === 'planning' ||
    !card.steps.length ||
    privateMessage(m) ||
    privateMessage(input) ||
    privateJob(job) ||
    task.attachments?.length ||
    task.sourceId ||
    task.routine ||
    card.connections?.length ||
    card.notes?.length ||
    card.instructions?.length ||
    card.steps.some(
      (step) =>
        !step ||
        !Object.hasOwn(stepTitle, step.kind) ||
        step.approval ||
        ['email', 'web', 'sources'].includes(step.kind),
    ),
  )
  return { card, sensitive }
}

function goals(s: Store, channel: string): PhoneProgress[] {
  const rows = s.db
    .prepare(
      `SELECT value FROM items WHERE kind='messages'
    AND json_extract(value,'$.channel')=? AND json_type(value,'$.goal')='object'
    AND COALESCE(json_extract(value,'$.internal'),0)=0
    ORDER BY json_extract(value,'$.updatedAt') DESC LIMIT 40`,
    )
    .all(channel)
  const entries: PhoneProgress[] = []
  for (const row of rows) {
    const message = JSON.parse(String(row.value)) as Message
    const info = goalInfo(s, channel, message)
    if (!info) continue
    const { card, sensitive } = info
    const current = card.steps.find((step) => step?.status !== 'done')
    entries.push({
      title: !sensitive && typeof card.title === 'string' ? short(card.title, 115) : undefined,
      at: message.updatedAt,
      phase: card.phase,
      total: card.steps.length,
      completed: card.steps.filter((step) => step?.status === 'done').length,
      step: !sensitive && current && card.phase === 'running' ? stepTitle[current.kind] : undefined,
    })
    if (entries.length === 12) break
  }
  return entries
}

/** Checking links is deliberately conservative. An explicit local preview
 * grants no access to a project, a source-backed output or a hidden thread. */
function shareableResult(s: Store, file: Artifact) {
  if (file.sources?.length || file.webSources?.length || file.webReview) return false
  const task = file.task ? s.get('tasks', file.task) : undefined
  if (
    file.task &&
    (!visibleTask(task, file.channel) ||
      task.attachments?.length ||
      task.sourceId ||
      task.routine ||
      task.objective ||
      !['review', 'done'].includes(task.status))
  )
    return false
  if (task?.goal) {
    const m = s.get('messages', task.goal)
    const info = m && goalInfo(s, file.channel, m)
    if (
      !info ||
      info.sensitive ||
      info.card.phase !== 'complete' ||
      !info.card.steps.some(
        (step) =>
          step.kind === file.kind &&
          step.status === 'done' &&
          step.artifact === file.id &&
          step.version === file.version,
      )
    )
      return false
  } else if (task && task.artifact !== file.id) return false
  // A Make result can be linked by a message even if a task is later removed.
  const rows = s.db
    .prepare(
      `SELECT value FROM items WHERE kind='messages' AND
    (json_extract(value,'$.artifact')=? OR json_extract(value,'$.task')=?) LIMIT 41`,
    )
    .all(file.id, file.task ?? null)
  if (rows.length > 40) return false
  let linked = !task || Boolean(task.goal)
  for (const row of rows) {
    const m = JSON.parse(String(row.value)) as Message
    if (m.channel !== file.channel || m.task !== file.task || privateMessage(m)) return false
    if (m.artifact !== file.id) continue
    const job = s.jobForMessage(m.id)
    if (
      m.role !== 'assistant' ||
      m.status !== 'done' ||
      !job ||
      job.mode !== 'artifact' ||
      job.compose.channel !== file.channel ||
      job.task !== file.task ||
      job.state !== 'finished' ||
      privateJob(job)
    )
      return false
    linked = true
  }
  return linked
}

// Walk only the rendered parts of Markdown. Avoid serialising token metadata,
// link destinations, HTML, front matter, comments, speaker notes and code.
function words(tokens: Token[], depth = 0): string {
  if (depth > 24) throw Error('Nested document')
  const inner = (children: Token[]) => words(children, depth + 1)
  return tokens
    .map((value) => {
      const t = value as MarkedToken
      switch (t.type) {
        case 'paragraph':
        case 'heading':
        case 'blockquote':
          return inner(t.tokens) + '\n\n'
        case 'list':
          return t.items.map((item) => '• ' + inner(item.tokens).trim()).join('\n') + '\n\n'
        case 'table':
          return (
            [t.header, ...t.rows]
              .map((row) => row.map((cell: Tokens.TableCell) => inner(cell.tokens)).join(' · '))
              .join('\n') + '\n\n'
          )
        case 'text':
          return t.tokens?.length ? inner(t.tokens) : t.text
        case 'strong':
        case 'em':
        case 'link':
          return inner(t.tokens)
        case 'escape':
        case 'codespan':
          return t.text
        case 'hr':
        case 'br':
          return '\n'
        case 'html':
          throw Error('HTML is unavailable')
        default:
          return ''
      }
    })
    .join('')
}

function prose(body: string) {
  const source = body.replace(/<!--[\s\S]*?-->/g, '')
  if (/<!--|-->|^[ \t]*---[ \t]*\r?\n|<\s*[!/?a-z]/i.test(source)) return
  const visible = words(marked.lexer(source))
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!visible) return
  const truncated = visible.length > 6000
  return { text: truncated ? visible.slice(0, 5999).toWellFormed() + '…' : visible, truncated }
}

function table(body: string) {
  const rows = csvRows(body)
  const width = Math.min(
    8,
    rows.reduce((max, row) => Math.max(max, row.length), 0),
  )
  if (!width || !rows.length) return
  let truncated = rows.length > 24 || rows.some((row) => row.length > width)
  const read = calculations(rows)
  const cells = rows.slice(0, 24).map((_, row) =>
    Array.from({ length: width }, (_, column) => {
      const cell = read(row, column).trim()
      // Do not echo an unevaluated formula or an embedded HTML/image payload.
      if (/^[=＝]|<\s*[!/?a-z]|data:[^,]*;base64,/i.test(cell)) return '—'
      if (cell.length > 120) truncated = true
      return short(cell, 120).toWellFormed()
    }),
  )
  return { cells, truncated }
}

function pinned(s: Store, pick: PhoneResultChoice) {
  const file = s.get('artifacts', pick.id)
  if (
    !file ||
    file.id !== pick.id ||
    file.channel !== pick.channel ||
    file.version !== pick.version ||
    !shareableResult(s, file)
  )
    return
  const kind = file.kind
  if (kind !== 'document' && kind !== 'slides' && kind !== 'sheet' && kind !== 'data') return
  const version = s.get('versions', file.id + '@' + file.version)
  if (
    !version ||
    version.artifact !== file.id ||
    version.version !== file.version ||
    typeof version.body !== 'string' ||
    version.body.length > 160_000
  )
    return
  const item: PhoneResult = { title: short(file.title, 120), kind, version: file.version, at: version.createdAt }
  const stamp = createHash('sha256')
    .update(JSON.stringify([file.id, file.channel, file.task, file.title, file.createdAt, item, version.body]))
    .digest('base64url')
  return { item, stamp, body: version.body }
}

function project(file: NonNullable<ReturnType<typeof pinned>>) {
  try {
    const content = file.item.kind === 'sheet' || file.item.kind === 'data' ? table(file.body) : prose(file.body)
    if (content) return { ...file.item, ...content }
  } catch {
    // Never fall back to raw Markdown, CSV or HTML.
  }
}

// Bind the exact approved rendering as well as the underlying revision.
// A future change to the parser cannot silently widen a paired phone's access.
function seal(source: string, preview: PhoneReview['preview']) {
  return createHash('sha256').update(source).update(JSON.stringify(preview)).digest('base64url')
}

export function reviewResult(s: Store, pick: PhoneResultChoice) {
  const file = pinned(s, pick)
  const preview = file && project(file)
  if (file && preview)
    return {
      preview,
      source: file.stamp,
      choice: { id: pick.id, channel: pick.channel, version: pick.version, stamp: seal(file.stamp, preview) },
    }
}

/** No work data is projected for old grants or for the normal chat feed.
 * Use fresh, registration-specific keys in place of workspace file IDs. */
export function phoneWork(
  s: Store,
  access: Registration,
  channel: string,
  request?: { result?: string },
): Pick<PhoneFeed, 'workAccess' | 'work'> {
  const selected = access.results?.filter((pick) => pick.channel === channel)
  const workAccess = { goals: access.goals === true, results: Boolean(selected?.length) }
  if (!workAccess.goals && !workAccess.results) return {}
  if (!request) return { workAccess }
  const work: PhoneWork = {}
  if (workAccess.goals) work.goals = goals(s, channel)
  if (selected?.length) {
    work.results = []
    for (const pick of selected) {
      const file = pinned(s, pick)
      if (!file || file.stamp !== pick.source) continue
      work.results.push({ ...file.item, key: pick.key })
      if (request.result === pick.key) {
        const preview = project(file)
        if (preview && seal(file.stamp, preview) === pick.stamp) work.preview = { ...preview, key: pick.key }
      }
    }
  }
  return { workAccess, work }
}
