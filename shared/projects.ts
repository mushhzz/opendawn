import type { ModelConfig } from './providers.ts'

/** Only the proposed message and local session identity are saved in the
 * originating chat. The review fetches a fresh selection on explicit request. */
export interface ProjectHandoffLink {
  type: 'handoff'
  id: string
  title: string
  text: string
  /** The recipient's user message, once delivered. */
  sent?: string
}

export interface ProjectHandoffContext {
  channel: string
  title: string
  project: string
  selected: string[]
  model: ModelConfig
  /** Binds the review to the project, selection, file contents and model. */
  guard: string
}

/** A coding session can connect to one explicit local project. */
export interface ProjectInfo {
  id: string
  channel: string
  name: string
  path: string
  scratch: boolean
  selected: string[]
  createdAt: number
  updatedAt: number
}

export interface ProjectListing {
  files: { path: string; bytes: number }[]
  truncated: boolean
}

export interface ProjectInput {
  summary: string
  /** Complete UTF-8 contents. Existing files must be in the original selection. */
  files: { path: string; content: string }[]
}

/** Server-only snapshot. Send only files' paths and content to the selected model. */
export interface ProjectContext {
  projectId: string
  channel: string
  files: { path: string; content: string; sha256: string }[]
}

export interface ProjectChange {
  path: string
  operation: 'add' | 'edit'
  patch: string
  additions: number
  deletions: number
  accepted?: boolean
}

export interface ProjectProposal {
  id: string
  channel: string
  message?: string
  createdAt: number
  updatedAt: number
  summary: string
  state: 'pending' | 'accepted' | 'partial' | 'rejected'
  changes: ProjectChange[]
}

export const PROJECT_LIMITS = {
  files: 8,
  bytes: 48 * 1024,
} as const
