import type { Preferences } from './app.ts'

export type ChatMemory = {
  source: string
  channel: string
  at: number
  quote: string
  preference: string
  approved: boolean
  replaces?: { source: string; preference: string }
}

export type MemoryDecision =
  { action: 'approve'; source: string; replaces?: string } | { action: 'dismiss' | 'forget'; source: string }

/** As in the local adapter, only a named, offline Ollama model is eligible.
 * The adapter also verifies /api/show and the installed model list at send time. */
export function offlineMemoryModel({ model }: Preferences) {
  return model.provider === 'ollama' && !!model.model.trim() && !/(^|[:/-])cloud($|[:/-])/i.test(model.model)
}

export function chatMemoryActive(prefs: Preferences) {
  return !!(prefs.generateMemory && prefs.history && prefs.memory && offlineMemoryModel(prefs))
}

export const workKinds = ['person', 'client', 'project', 'decision', 'goal', 'topic'] as const
export const workAttentionLevels = ['normal', 'prioritize', 'quiet'] as const
export const workLinkLimit = 12
export type WorkKind = (typeof workKinds)[number]
export type WorkAttention = (typeof workAttentionLevels)[number]

/** Separate opt-ins. Existing chat history and writing preferences grant none of these. */
export type WorkMemoryOptions = { recall: boolean; suggest: boolean; briefs: boolean }
export const defaultWorkOptions: WorkMemoryOptions = { recall: false, suggest: false, briefs: false }
export type WorkLocalModel = { model: string; origin: string; fingerprint: string; trusted: boolean }
export function workMemoryAvailable(prefs: Preferences, local?: WorkLocalModel) {
  const trusted = prefs.model.provider === 'openai' && local?.trusted && local.model === prefs.model.model
  return !!(prefs.memory && prefs.history && (offlineMemoryModel(prefs) || trusted))
}

export type WorkFact = {
  kind: WorkKind
  name: string
  detail: string
  aliases: string[]
  links: string[]
  attention: WorkAttention
}

export type WorkMemory = WorkFact & {
  id: string
  channel: string
  enabled: boolean
  approved: boolean
  origin: 'settings' | 'instruction' | 'suggestion'
  source?: { id: string; quote: string; at: number }
  attentionSource?: { id: string; quote: string; at: number }
  updatedAt: number
}

export type WorkMemoryState = {
  version: string
  options: WorkMemoryOptions
  local?: WorkLocalModel
  items: WorkMemory[]
}

export type WorkMemoryChange =
  | { action: 'trust'; target: string; value: boolean }
  | { action: 'access'; option: keyof WorkMemoryOptions; value: boolean }
  | { action: 'add'; channel: string; fact: WorkFact }
  | { action: 'edit'; id: string; fact: WorkFact }
  | { action: 'enable'; id: string; enabled: boolean }
  | { action: 'approve'; id: string; fact?: WorkFact }
  | { action: 'dismiss' | 'forget'; id: string }
