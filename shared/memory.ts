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
