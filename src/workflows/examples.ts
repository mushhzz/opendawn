import { artifactLabels, type Message, type Task, type Workspace } from '../../shared/app.ts'
import { deliverables, goalStepLimit, type Deliverable } from '../../shared/goals.ts'
import { privateWorkflowText, validInputName, workflowLimits, type WorkflowStep } from '../../shared/workflows.ts'

export const workflowLabels: Record<Deliverable, string> = {
  ...artifactLabels,
  analysis: 'Analysis',
  email: 'Email draft',
}

export type WorkflowExample = {
  id: string
  source: 'Request' | 'Goal' | 'Related tasks'
  steps: WorkflowStep[]
}

// A future payload type should require a deliberate decision before its text
// is offered as an example. Never copy a whole message, task or goal step.
const requestFields = new Set<keyof Message>([
  'id',
  'channel',
  'task',
  'role',
  'text',
  'status',
  'createdAt',
  'updatedAt',
  'saved',
  'reactions',
  'internal',
  'attachments',
])

function usable(text: string) {
  return !!text.trim() && text.length <= workflowLimits.instruction && !privateWorkflowText(text)
}

function normalTask(task: Task) {
  return (
    !task.routine &&
    !task.finding &&
    !task.sourceId &&
    !task.attachments?.length &&
    task.status !== 'suggested' &&
    task.status !== 'archived'
  )
}

function requestStep(text: string, task?: Task): WorkflowStep {
  const kind =
    task?.kind || (/\b(?:draft|write|prepare|compose|send)\b.{0,40}\be-?mail\b/i.test(text) ? 'email' : 'analysis')
  return { kind, instruction: text.trim() }
}

/** Pure projection of already visible chat data, called only from the picker.
 * Everything is an aggregate view, but a workflow still has exactly one home. */
export function workflowExamples(channel: string, data: Pick<Workspace, 'messages' | 'tasks'>) {
  const tasks = new Map<string, Task>()
  const groups = new Map<string, Task[]>()
  for (const t of data.tasks) {
    if (t.channel !== channel || !normalTask(t)) continue
    tasks.set(t.id, t)
    if (t.objective) {
      const group = groups.get(t.objective) || []
      group.push(t)
      groups.set(t.objective, group)
    }
  }
  const examples: WorkflowExample[] = []
  for (const m of data.messages) {
    if (m.channel !== channel || m.internal || m.status !== 'done' || m.attachments?.length) continue
    const task = m.task ? tasks.get(m.task) : undefined
    if (m.task && !task) continue
    if (
      m.role === 'assistant' &&
      task?.goal === m.id &&
      m.goal &&
      (m.goal.phase === 'ready' || m.goal.phase === 'complete')
    ) {
      const steps: WorkflowStep[] = []
      for (const { kind, instruction } of m.goal.steps) {
        if (deliverables.includes(kind as Deliverable) && usable(instruction))
          steps.push({ kind: kind as Deliverable, instruction })
      }
      if (steps.length && steps.length <= goalStepLimit) examples.push({ id: m.id, source: 'Goal', steps })
      continue
    }
    if (
      m.role !== 'user' ||
      task?.goal ||
      !usable(m.text) ||
      Object.keys(m).some((key) => !requestFields.has(key as keyof Message))
    )
      continue
    const group = groups.get(m.id)
    if (group && group.length > 1 && group.length <= goalStepLimit) {
      // Only use split clauses that are literally present in the selected
      // request. Never use a later task note, generated summary or result.
      const steps = group.map((t) => requestStep(t.prompt && m.text.includes(t.prompt) ? t.prompt : m.text, t))
      examples.push({ id: m.id, source: 'Related tasks', steps })
    } else examples.push({ id: m.id, source: 'Request', steps: [requestStep(m.text, task)] })
  }
  return examples
}

/** Replace literal text across all steps without editing an existing input. */
export function makeWorkflowInput(steps: WorkflowStep[], phrase: string, name: string) {
  const match = phrase.trim()
  const input = name.trim()
  if (!match || /[{}]/.test(match) || !validInputName(input)) return
  let count = 0
  const next = steps.map((step) => ({
    ...step,
    instruction: step.instruction
      .split(/(\{\{[^{}]*\}\})/)
      .map((part, index) =>
        index % 2
          ? part
          : part.replaceAll(match, () => {
              count++
              return '{{' + input + '}}'
            }),
      )
      .join(''),
  }))
  if (count && next.every((s) => s.instruction.length <= workflowLimits.instruction)) return { steps: next, count }
}
