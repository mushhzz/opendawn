import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { deliverables, goalStepLimit } from '../../shared/goals.ts'
import { workflowKey, workflowLimits, workflowProblem, type Workflow } from '../../shared/workflows.ts'
import { AppError, type Store } from '../store.ts'
import { id } from '../schema.ts'

// These are owner-authored templates. They never enter global chat history,
// notes, model context, scheduled work or companion snapshots by default.
export function createWorkflowStorage(s: Store) {
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS workflows(
      id TEXT PRIMARY KEY, channel TEXT NOT NULL,
      name TEXT NOT NULL, name_key TEXT NOT NULL,
      steps TEXT NOT NULL CHECK(json_valid(steps)),
      revision INTEGER NOT NULL,
      channel_kind TEXT NOT NULL DEFAULT 'channels' CHECK(channel_kind='channels'),
      FOREIGN KEY(channel_kind,channel) REFERENCES items(kind,id) ON DELETE CASCADE,
      UNIQUE(channel,name_key)
    );
    CREATE TABLE IF NOT EXISTS workflow_runs(
      request TEXT PRIMARY KEY, workflow TEXT NOT NULL, fingerprint TEXT NOT NULL, goal TEXT NOT NULL,
      message_kind TEXT NOT NULL DEFAULT 'messages' CHECK(message_kind='messages'),
      FOREIGN KEY(workflow) REFERENCES workflows(id) ON DELETE CASCADE,
      FOREIGN KEY(message_kind,goal) REFERENCES items(kind,id) ON DELETE CASCADE
    );
  `)
}

const draft = z.strictObject({
  channel: id,
  name: z.string().max(workflowLimits.name),
  steps: z
    .array(
      z.strictObject({
        kind: z.enum(deliverables),
        instruction: z.string().max(workflowLimits.instruction),
      }),
    )
    .min(1)
    .max(goalStepLimit),
})
export const revision = z.number().int().positive()
const update = draft.extend({ revision })
const remove = z.strictObject({ channel: id, revision })
const stored = update.extend({ id: z.uuid() })

export function checkWorkflowChannel(s: Store, channel: string) {
  const c = s.get('channels', channel)
  const parent = c?.parent && s.get('channels', c.parent)
  if (
    !c ||
    c.archived ||
    !['main', 'channel'].includes(c.kind) ||
    (c.parent && (!parent || parent.kind !== 'group' || parent.archived || parent.parent))
  )
    throw new AppError('Choose an active chat for this workflow.', 409)
}

function decode(row: Record<string, unknown>) {
  const workflow = stored.parse({ ...row, steps: JSON.parse(String(row.steps)) })
  const problem = workflowProblem(workflow)
  if (problem) throw new AppError(problem, 409)
  return workflow
}

export function listWorkflows(s: Store, channel: string): Workflow[] {
  checkWorkflowChannel(s, channel)
  return s.db
    .prepare('SELECT id,channel,name,steps,revision FROM workflows WHERE channel=? ORDER BY name_key')
    .all(channel)
    .map(decode)
}

export function needWorkflow(s: Store, channel: string, workflowId: string, version: number): Workflow {
  checkWorkflowChannel(s, channel)
  const row = s.db
    .prepare('SELECT id,channel,name,steps,revision FROM workflows WHERE channel=? AND id=?')
    .get(channel, workflowId)
  if (!row) throw new AppError('This workflow is no longer available here.', 404)
  if (row.revision !== version)
    throw new AppError('This workflow changed. Reopen it to review its current steps.', 409)
  return decode(row)
}

export function saveWorkflow(s: Store, raw: unknown, workflowId?: string): Workflow {
  const data = workflowId === undefined ? { ...draft.parse(raw), revision: undefined } : update.parse(raw)
  const problem = workflowProblem(data)
  if (problem) throw new AppError(problem)
  const { channel } = data
  const name = data.name.trim().replace(/\s+/g, ' ')
  const steps = data.steps.map(({ kind, instruction }) => ({ kind, instruction: instruction.trim() }))
  const key = workflowKey(name)
  return s.atomic(() => {
    checkWorkflowChannel(s, channel)
    const current =
      data.revision === undefined ? undefined : needWorkflow(s, channel, z.uuid().parse(workflowId), data.revision)
    const existing = s.db.prepare('SELECT id FROM workflows WHERE channel=? AND name_key=?').get(channel, key)
    if (existing && existing.id !== current?.id)
      throw new AppError('Choose a different workflow name in this chat.', 409)
    if (!current) {
      const count = s.db.prepare('SELECT count(*) AS total FROM workflows WHERE channel=?').get(channel)
      if (Number(count?.total) >= workflowLimits.saved)
        throw new AppError('Remove an unused workflow before adding another in this chat.', 409)
    }
    const next = { id: current?.id || randomUUID(), channel, revision: (current?.revision || 0) + 1, name, steps }
    s.db
      .prepare(
        `
      INSERT INTO workflows (id,channel,revision,name,name_key,steps) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, name=excluded.name,
        name_key=excluded.name_key, steps=excluded.steps
    `,
      )
      .run(next.id, channel, next.revision, name, key, JSON.stringify(steps))
    s.touch()
    return next
  })
}

export function deleteWorkflow(s: Store, workflowId: string, raw: unknown) {
  const { channel, revision } = remove.parse(raw)
  s.atomic(() => {
    const workflow = needWorkflow(s, channel, workflowId, revision)
    s.db.prepare('DELETE FROM workflows WHERE id=? AND channel=?').run(workflow.id, channel)
    s.touch()
  })
}
