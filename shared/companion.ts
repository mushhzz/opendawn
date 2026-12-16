import type { TaskStatus, MessageStatus } from './app.ts'
import type { GoalPhase } from './goals.ts'

export interface PhoneResultChoice {
  id: string
  channel: string
  version: number
}
export type PhoneResultKind = 'document' | 'slides' | 'sheet' | 'data'
export interface PhoneResult {
  title: string
  kind: PhoneResultKind
  version: number
  at: number
}
export type PhonePreview = PhoneResult & { truncated: boolean } & ({ text: string } | { cells: string[][] })
/** A desktop review binds permission to this exact projected revision. */
export interface PhoneReview {
  choice: PhoneResultChoice & { stamp: string }
  preview: PhonePreview
}
export interface PhoneProgress {
  title?: string
  at: number
  phase: GoalPhase
  completed: number
  total: number
  step?: string
}
export interface PhoneWork {
  goals?: PhoneProgress[]
  results?: (PhoneResult & { key: string })[]
  preview?: PhonePreview & { key: string }
}

/** The desktop receives scopes and device labels. Pairing codes and public
 * keys never enter the main workspace snapshot, client storage or exports. */
export interface PhoneAccess {
  origin: string
  login: string
  channels: string[]
  /** Pin questions to the owner's selected Ollama model, or disable them. */
  model?: string
  saveTasks: boolean
  goals?: true
  results?: PhoneResultChoice[]
}
export interface PhoneDevice {
  id: string
  name: string
  added: number
  expires: number
}
export interface PhoneSettings {
  port: number
  listening: boolean
  access?: PhoneAccess & { id: string }
  devices: PhoneDevice[]
  pending?: { id: string; expires: number }
}
export interface PhoneCode {
  id: string
  code: string
  expires: number
}
export interface PhoneTurn {
  id: string
  at: number
  role: 'user' | 'assistant'
  status: MessageStatus
  text: string
  warning?: string
  brief?: { calendar: string; items: { title: string; detail: string }[] }
}
export interface PhoneFeed {
  /** Only visible content contributes to this value. */
  digest?: string
  device: PhoneDevice
  channels: { id: string; title: string }[]
  selected?: string
  timezone: string
  /** A model is present only while approved and available in Settings. */
  model?: string
  saveTasks: boolean
  /** Absent for pre-existing grants. Previews are fetched only on demand. */
  workAccess?: { goals: boolean; results: boolean }
  work?: PhoneWork
  activity?: { canStop: boolean; id: string }
  turns: PhoneTurn[]
  brief?: PhoneTurn
  tasks: { title: string; status: TaskStatus; priority: boolean; at: number }[]
}
