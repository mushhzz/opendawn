/** Messages and choices safe to share with the UI. Credentials stay outside the app. */
export type ProviderId = 'ollama' | 'openai' | 'claude' | 'codex'

/** CLI settings are an explicit subset of the levels advertised for each model.
 * An omitted level lets the provider pick for this request. */
export const reasoningEfforts = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
] as const
export type ReasoningEffort = (typeof reasoningEfforts)[number]
export function acceptsEffort(provider: ProviderId, level: unknown): level is ReasoningEffort {
  if (typeof level !== 'string') return false
  if (provider === 'claude') return ['low', 'medium', 'high', 'xhigh', 'max'].includes(level)
  return provider === 'codex' && reasoningEfforts.some((e) => e === level)
}

/** Public selection metadata only. Raw CLI catalog entries can include
 * developer prompts, account details and executable configuration. */
export interface ModelInfo {
  id: string
  name: string
  resolvedModel?: string
  supportsFastMode?: boolean
  supportsAdaptiveThinking?: boolean
  description?: string
  supportsImages?: boolean
  efforts?: string[]
  defaultEffort?: string
  contextWindow?: number
  requestedContext?: number
  thinkingOptions?: (boolean | string)[]
  isDefault?: boolean
}

export interface ModelConfig {
  provider: ProviderId
  /** An empty string selects the CLI or server default. */
  model: string
  reasoningEffort?: ReasoningEffort
  /** An Ollama /api/show value. Omit to keep task-specific thinking behavior. */
  ollamaThinking?: boolean | string
}

export interface ModelMessage {
  role: 'user' | 'assistant'
  content: string
  /** Base64-encoded PNG, JPEG, or WebP data URLs, only on user messages. */
  images?: string[]
}

export interface ModelRequest {
  /** Optional server-only pin for an explicitly trusted local endpoint and
   * named model. The fingerprint contains no URL, private path or credentials. */
  localEndpoint?: { fingerprint: string; allowed?: () => boolean }
  /** Optional functions. Adapters capture arguments only after a completed call. */
  tools?: {
    definition: { name: string; description: string; parameters: Record<string, unknown> }
    call?: unknown
  }[]
  config: ModelConfig
  system: string
  messages: ModelMessage[]
  signal?: AbortSignal
  /** Local servers use JSON object mode. For CLIs the prompt must request JSON. */
  responseFormat?: 'json'
  /** Optional server-provided schema for local structured output. */
  jsonSchema?: Record<string, unknown>
  /** Request task-specific thinking on compatible local runtimes. */
  thinking?: boolean
  /** Maximum completion length for local servers, from 1 through 8192 tokens. */
  maxTokens?: number
}

export interface ProviderStatus {
  id: ProviderId
  name: string
  available: boolean
  local: boolean
  models: string[]
  /** Older adapters or previews may provide just the string IDs. */
  modelInfo?: ModelInfo[]
  catalogSource?: 'cli' | 'bundled' | 'fallback' | 'endpoint'
  defaultModel: string
  supportsImages: boolean
  detail: string
}

export const DEFAULT_MODEL: ModelConfig = { provider: 'ollama', model: 'qwen3.5:4b' }
