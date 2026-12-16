import { type Artifact, type ArtifactKind, type Task } from '../../shared/app.ts'
import { AppError, type Job, type Store } from '../store.ts'
import { version } from '../files.ts'

const labels: Record<ArtifactKind, RegExp> = {
  slides: /\b(?:deck|presentation|slides?|pptx|powerpoint)\b/i,
  document: /\b(?:document|docx?|report|write[- ]?up|memo|paper|one[- ]?pager|proposal|briefing|guide)\b/i,
  sheet: /\b(?:spreadsheet|sheet|workbook|excel|csv|xlsx|cells?)\b/i,
  data: /\b(?:chart|graph|plot|data ?set|data table)\b/i,
  whiteboard: /\b(?:whiteboard|mind map|kanban|board)\b/i,
  design: /\b(?:design|poster|banner|logo|flyer|mockup)\b/i,
  page: /\b(?:dashboard|website|web ?page|prototype|html|web ?app)\b/i,
  motion: /\b(?:animation|motion)\b/i,
}
function goalFor(store: Store, task: Task) {
  const message = task.goal ? store.get('messages', task.goal) : undefined
  if (message?.channel === task.channel && message.task === task.id && message.goal?.phase === 'complete')
    return message.goal
}

/** A goal may produce several files. The task's last artifact is only a
 * display shortcut. Never let it choose the target of an ambiguous edit. */
export function targetInGoal(store: Store, task: Task, text: string, edit: boolean) {
  const goal = goalFor(store, task)
  if (!goal) return
  const ids = new Set(goal.steps.map((step) => step.artifact).filter((id): id is string => !!id))
  for (const message of store.all('messages')) {
    if (
      message.task === task.id &&
      message.channel === task.channel &&
      message.artifact &&
      message.role === 'assistant' &&
      message.status === 'done'
    )
      ids.add(message.artifact)
  }
  const files = [...ids]
    .map((id) => store.get('artifacts', id))
    .filter((file): file is Artifact => file?.channel === task.channel)
  if (!files.length) return
  const lower = text.toLowerCase()
  const named = files.filter((file) => file.title.length >= 5 && lower.includes(file.title.toLowerCase()))
  const kinds = (Object.keys(labels) as ArtifactKind[]).filter((k) => labels[k].test(text))
  const candidates = named.length ? named : files.filter((f) => kinds.includes(f.kind))
  if (candidates.length === 1 && (named.length === 1 || kinds.length === 1)) return candidates[0]
  if (!edit) return
  if (
    !named.length &&
    !kinds.length &&
    files.length === 1 &&
    !/\b(?:e-?mail|reply|analysis|draft|findings|summary)\b/i.test(text)
  )
    return files[0]
  throw new AppError(
    'Name one file to edit, or open it in Make. ' +
      files
        .map((f) => f.title)
        .slice(0, 5)
        .join(' · '),
    409,
  )
}

/** Bounded, read-only snapshots from a completed plan. Never re-fetch app
 * records, upload attachments, or include the separate email approval. */
export function priorGoal(store: Store, job: Job, task: Task) {
  if (
    !job.goalThread ||
    job.goalThread !== task.goal ||
    job.task !== task.id ||
    job.compose.channel !== task.channel
  )
    return
  const card = goalFor(store, task)
  if (!card) return
  const finished = card.steps.filter(
    (step) => step.status === 'done' && ['web', 'sources', 'check', 'email'].indexOf(step.kind) === -1,
  )
  const limit = Math.floor(9600 / Math.max(finished.length, 1))
  const outputs = finished.map((step) => {
    const file = step.artifact ? store.get('artifacts', step.artifact) : undefined
    if (
      step.artifact &&
      (!file ||
        file.channel !== task.channel ||
        !step.version ||
        !store.get('versions', file.id + '@' + step.version))
    )
      return { kind: step.kind, removed: true }
    const current = !!file && (file.id === job.reference?.id || file.id === job.compose.artifact)
    const include = !current && ((!job.reference && !job.compose.artifact) || step.kind === 'analysis')
    const text = !include ? '' : file ? version(store, file.id, step.version).body : step.result || ''
    return {
      kind: step.kind,
      title: file?.title || step.note,
      originalVersion: step.version,
      currentVersion: file?.version,
      text: text.slice(0, limit) || undefined,
      partial: text.length > limit || undefined,
    }
  })
  return {
    outputs,
    instructions: card.instructions?.map((text) => text.slice(0, 400)).slice(-4),
    cautions: card.steps
      .find((step) => step.kind === 'check')
      ?.warnings?.slice(0, 6)
      .map((w) => w.slice(0, 320)),
    draft: card.steps.some((step) => step.approval)
      ? 'Separate email review. Delivery status unknown.'
      : undefined,
  }
}
