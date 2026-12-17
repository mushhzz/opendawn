import { AppError } from '../store.ts'
import type { ModelConfig } from '../../shared/providers.ts'

// The local API's unnamed default can change between requests. Only retry
// with a specific selection on that adapter. Ollama retains its own default.
export const supportsFileRepair = (config: ModelConfig) =>
  config.provider === 'ollama' || (config.provider === 'openai' && !!config.model)

export class FormatError extends AppError {}

export function requireFormat(value: unknown, message: string): asserts value {
  if (!value) throw new FormatError(message)
}

export function label(value: unknown, type: string, limit = 180) {
  requireFormat(
    typeof value === 'string' && value.trim() && value.length <= limit,
    'The model returned a missing or unusable ' + type + '.',
  )
  return value.replace(/\s+/g, ' ').trim()
}

/** JSON.parse silently discards all but the last copy of a repeated key.
 * Inspect keys at each object depth while skipping quoted braces in values. */
export function readObject(raw: string): Record<string, unknown> {
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    throw new FormatError('The model did not return valid JSON.')
  }
  requireFormat(data && typeof data === 'object' && !Array.isArray(data), 'The model must return one JSON object.')
  const levels: Set<string>[] = []
  for (const [token] of raw.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    if (token === '{') {
      requireFormat(levels.length < 4, 'Use a flat JSON object.')
      levels.push(new Set())
    } else if (token === '}') levels.pop()
    else if (token.endsWith(':')) {
      const key: string = JSON.parse(token.slice(0, -1))
      const keys = levels.at(-1)!
      requireFormat(!keys.has(key), 'Use each JSON field exactly once.')
      keys.add(key)
    }
  }
  return data
}

export type GeneratedFile = { title: string; body: string }
