import type { ModelConfig } from './providers.ts'

/** The server is the sole executor. A plan can request these outputs, never arbitrary tools. */
export const deliverables = [
  'analysis',
  'document',
  'slides',
  'sheet',
  'email',
  'whiteboard',
  'page',
  'data',
  'design',
  'motion',
] as const
export type Deliverable = (typeof deliverables)[number]
export type StepKind = Deliverable | 'web' | 'sources' | 'check'

export const stepTitle: Record<StepKind, string> = {
  web: 'Review web sources',
  sources: 'Check connected apps',
  analysis: 'Analyse the evidence',
  document: 'Write a document',
  slides: 'Build a presentation',
  sheet: 'Build a spreadsheet',
  email: 'Prepare an email draft',
  whiteboard: 'Create a whiteboard',
  page: 'Build a web page',
  data: 'Create a data visualisation',
  design: 'Create a design',
  motion: 'Create an animation',
  check: 'Check the work',
}
export const goalPhase = {
  planning: 'Making a plan',
  ready: 'Review the plan',
  running: 'Working',
  paused: 'Paused',
  blocked: 'Needs your input',
  complete: 'Ready for review',
  cancelled: 'Cancelled',
} as const
export type GoalPhase = keyof typeof goalPhase
export type StepDraft = { kind: StepKind; instruction: string }
export interface GoalStep extends StepDraft {
  status: 'pending' | 'working' | 'done' | 'failed'
  attempts: number
  note?: string
  /** Only a finished analysis or an explicit review result belongs here. */
  result?: string
  artifact?: string
  version?: number
  approval?: string
  warnings?: string[]
  revised?: boolean
  startedAt?: number
  completedAt?: number
}
export interface GoalCard {
  title: string
  revision: number
  phase: GoalPhase
  planner: ModelConfig
  model: ModelConfig
  reviewer?: ModelConfig
  /** One optional local correction, always followed by a new verdict. */
  revise?: boolean
  revisionAttempt?: { step: number; concerns: string[]; result: 'checking' | 'kept' | 'revised' }
  steps: GoalStep[]
  /** Only the names and ids of sources explicitly approved for the run. */
  connections?: { id: string; name: string; createdAt: string }[]
  /** Saved instructions are read by identity and revision, never copied into the card. */
  notes?: GoalNote[]
  instructions?: string[]
  detail?: string
  completedAt?: number
  expiresAt?: number
  modelCalls: number
  estimatedCalls?: number
}
export type GoalNote = { id: string; updatedAt: number }
export const goalNoteLimit = 8
export const goalNoteChars = 10000
export const goalStepLimit = 7
export const goalCreditLimit = 20
export const isRemote = (m: ModelConfig) => m.provider === 'codex' || m.provider === 'claude'
export const sameModel = (a: ModelConfig, b: ModelConfig) => a.provider === b.provider && a.model === b.model
export function modelLabel(m: ModelConfig) {
  const label = { ollama: 'Ollama', openai: 'Local API', claude: 'Claude Code', codex: 'Codex' }[m.provider]
  return m.model ? label + ' · ' + m.model : label
}
export const isActiveGoal = (p: GoalPhase) => p !== 'complete' && p !== 'cancelled'
export function goalCount(steps: StepDraft[], review?: boolean) {
  return steps.reduce(
    (n, s) =>
      n + (s.kind === 'web' || s.kind === 'sources' ? 0 : s.kind === 'check' ? Number(Boolean(review)) : 1),
    0,
  )
}
export const stepDrafts: Record<StepKind, string> = {
  web: 'Choose public pages for this goal.',
  sources: '',
  analysis: 'Compare the evidence, identify gaps and recommend next steps.',
  document: 'Write a concise, editable report with the key findings and recommendations.',
  slides: 'Prepare a presentation covering the findings and recommended next steps.',
  sheet: 'Organise the relevant data into a clear table with named columns.',
  email: 'Draft an unsent message summarising the outcome and the next action.',
  whiteboard: 'Arrange the important ideas and decisions into a whiteboard.',
  page: 'Create a working, self-contained page for the requested audience.',
  data: 'Create a chart from the supplied figures with clear labels and numeric values.',
  design: 'Design a graphic with the supplied copy and a clear visual hierarchy.',
  motion: 'Create a looping animation with a reduced motion alternative.',
  check: 'Check the requested outputs and flag missing or unsupported details.',
}
export function freshStep({ kind, instruction }: StepDraft): GoalStep {
  return { kind, instruction, status: 'pending', attempts: 0 }
}
