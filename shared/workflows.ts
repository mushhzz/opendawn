import { deliverables, goalStepLimit, type Deliverable } from './goals.ts'

export type WorkflowLink = { type: 'workflows'; id?: string; teach?: true }
export type WorkflowStep = { kind: Deliverable; instruction: string }
export type WorkflowDraft = { name: string; steps: WorkflowStep[] }
export type Workflow = WorkflowDraft & { id: string; channel: string; revision: number }
export const workflowLimits = { name: 64, instruction: 520, inputs: 8, value: 240, inputName: 32, saved: 50 }

// An input is plain text in a goal step. There are no expressions, paths, tool
// names, default values or references to the original conversation.
const inputName = /[A-Za-z][A-Za-z0-9_-]*(?: [A-Za-z0-9_-]+)*/
const input = new RegExp('\\{\\{(' + inputName.source + ')\\}\\}', 'g')
const hidden = /[\p{Cf}\p{Cs}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/u
const privateData = [
  /[a-z][\w+.-]*:\/\/|file:\/|www\.|\S+@\S+\.\S+|[?&#][^\s=&?#]{1,100}=/i,
  /(?:^|\s)(?:~\/|\/(?:Users|home|etc|private|var)\/|[a-z]:\\)/i,
  /(?:^|[^a-z])(?:password|passcode|passwd|passphrase|passkey|secret|credentials?|token|api[ _-]?key|private[ _-]?key|authorization|cookie|otp|pin|session[ _-]?id|(?:recovery|verification|access|one[ _-]?time)[ _-]?code|seed[ _-]?phrase)(?![a-z])/i,
  /(?:password|secret|token|api[ _-]?key|session|code)["']?\s*[:=]|\b(?:bearer|basic)\s+[\w+/.-]{6,}/i,
  /-----BEGIN [^\n]*KEY-----|(?:sk-|gh[pousr]_|github_pat_|AKIA|ASIA|xox[baprs]-|AIza|glpat-|npm_)[\w-]{8,}|eyJ[\w-]{8,}\.[\w-]{8,}\./,
  /[a-f\d]{32,}|[a-z\d+/_=-]{48,}|(?:\d[ -]?){13,}/i,
]

/** An extra check on the narrow, explicitly reviewed text fields. Never pass
 * a message, attachment, tool result or connection record into storage. */
export function privateWorkflowText(text: string) {
  const normalized = text.normalize('NFKC')
  return hidden.test(text) || privateData.some((pattern) => pattern.test(normalized))
}

export function workflowKey(name: string) {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function validInputName(name: string) {
  return (
    name.length <= workflowLimits.inputName && !privateWorkflowText(name) && inputName.exec(name)?.[0] === name
  )
}

export function workflowInputs(steps: WorkflowStep[]) {
  const names = new Map<string, string>()
  for (const step of steps)
    for (const [, name] of step.instruction.matchAll(input))
      if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name)
  return [...names.values()]
}

export function workflowProblem({ name, steps }: WorkflowDraft) {
  if (!name.trim() || name.length > workflowLimits.name || /[{}\r\n\t]/.test(name))
    return 'Give the workflow a short name without braces.'
  if (privateWorkflowText(name)) return 'Remove links, addresses or private details from the name.'
  if (!steps.length || steps.length > goalStepLimit) return 'Choose one to ' + goalStepLimit + ' steps.'
  const seen = new Set<string>()
  for (const { kind, instruction } of steps) {
    if (!deliverables.includes(kind)) return 'Choose a supported goal output.'
    if (!instruction.trim() || instruction.length > workflowLimits.instruction)
      return 'Give each step an instruction of up to ' + workflowLimits.instruction + ' characters.'
    if (privateWorkflowText(instruction))
      return 'Remove links, addresses, credentials or hidden characters from the steps.'
    if (/[{}]/.test(instruction.replace(input, '')))
      return 'Write inputs like {{client}}. Start with a letter and use letters, numbers, spaces, _ or -.'
    const key = kind === 'email' ? kind : kind + ':' + instruction.trim().toLowerCase()
    if (seen.has(key))
      return kind === 'email'
        ? 'Use one email draft per workflow.'
        : 'Give repeated outputs different instructions.'
    seen.add(key)
  }
  const names = workflowInputs(steps)
  if (names.length > workflowLimits.inputs) return 'Use up to ' + workflowLimits.inputs + ' different inputs.'
  if (names.some((n) => n.length > workflowLimits.inputName)) return 'Keep input names to 32 characters.'
  return ''
}

/** Positional values are bound to first appearance in one exact revision.
 * Replacements happen once and never interpret dollar signs in a value. */
export function fillWorkflow(steps: WorkflowStep[], values: string[]) {
  const inputs = new Map(workflowInputs(steps).map((name, i) => [name.toLowerCase(), values[i]?.trim()]))
  return steps.map(({ kind, instruction }) => ({
    kind,
    instruction: instruction.replace(input, (match, name: string) => inputs.get(name.toLowerCase()) || match),
  }))
}

export function workflowRunProblem(workflow: WorkflowDraft, values: string[], context = '') {
  const issue = workflowProblem(workflow)
  if (issue) return issue
  if (values.length !== workflowInputs(workflow.steps).length || values.some((v) => !v.trim()))
    return 'Fill in each input for this run.'
  if (values.some((v) => v.length > workflowLimits.value || /[\r\n\t]/.test(v)))
    return 'Keep each input to a single line of up to ' + workflowLimits.value + ' characters.'
  if (context.length > workflowLimits.instruction) return 'Keep this run’s context to 520 characters.'
  if ([context, ...values].some((v) => /[{}]/.test(v) || privateWorkflowText(v)))
    return 'Remove links, addresses, braces, credentials or hidden characters from this run.'
  // Check the final text too. Two harmless-looking fragments could combine
  // into a private value, duplicate, or instruction too long for the goal.
  return workflowProblem({ name: workflow.name, steps: fillWorkflow(workflow.steps, values) })
}
