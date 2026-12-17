import { acceptsEffort, type ModelRequest, type ProviderStatus } from '../../shared/providers.ts'
import { cliStatus, cliStream } from './cli.ts'
import { localStatus, localStream } from './local.ts'
import { InvalidModelJson, ModelError, parseImage, validModelName } from './wire.ts'

let pending: Promise<ProviderStatus[]> | undefined
/** Share simultaneous refreshes, but never persist an account's model list.
 * Catalog discovery requests only metadata. No conversation or model turn. */
export function discoverProviders(): Promise<ProviderStatus[]> {
  return (pending ??= Promise.all([
    localStatus('ollama', true),
    localStatus('openai'),
    cliStatus('claude'),
    cliStatus('codex'),
  ]).finally(() => {
    pending = undefined
  }))
}

function validate({ config, messages, maxTokens }: ModelRequest) {
  if (config.model !== '' && !validModelName(config.model, config.provider))
    throw new ModelError('Choose a valid model name.')
  if (config.reasoningEffort !== undefined && !acceptsEffort(config.provider, config.reasoningEffort))
    throw new ModelError('Choose a supported reasoning effort.')
  if (config.ollamaThinking !== undefined && config.provider !== 'ollama')
    throw new ModelError('Choose a supported thinking option.')
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 8192)) {
    throw new ModelError('Choose an output limit between 1 and 8,192 tokens.')
  }
  if (!messages.length) throw new ModelError('A message is required.')
  for (const message of messages) {
    if (!['user', 'assistant'].includes(message.role) || typeof message.content !== 'string')
      throw new ModelError('Invalid conversation message.')
    if (message.images?.length) {
      if (message.role !== 'user') throw new ModelError('Only user messages may include images.')
      for (const image of message.images) parseImage(image)
    }
  }
}

/** Never retry across providers. Opting into a CLI is an explicit choice to send context online. */
export async function* streamModel(data: ModelRequest): AsyncGenerator<string> {
  data.signal?.throwIfAborted()
  validate(data)
  const id = data.config.provider
  if (data.localEndpoint !== undefined && id !== 'openai' && id !== 'ollama')
    throw new ModelError('This request can only use the trusted local model.')
  const deadline = AbortSignal.timeout(10 * 60 * 1000)
  const signal = data.signal ? AbortSignal.any([data.signal, deadline]) : deadline
  const json = data.responseFormat === 'json'
  const request = json
    ? {
        ...data,
        system: data.system + '\nRespond with one valid JSON object. Omit markdown fences and commentary.',
      }
    : data
  try {
    let stream: AsyncGenerator<string>
    switch (id) {
      case 'ollama':
      case 'openai':
        stream = localStream(id, request, signal)
        break
      case 'claude':
      case 'codex':
        stream = cliStream(id, request, signal)
        break
      default:
        throw new ModelError('Select a supported model provider.')
    }
    let received = false
    let result = ''
    for await (const token of stream) {
      signal.throwIfAborted()
      if (token.trim()) received = true
      if (json) {
        result += token
        if (result.length > 1024 * 1024) throw new ModelError('The model returned too much data.')
      } else yield token
    }
    signal.throwIfAborted()
    if (!received && !request.tools?.some((t) => t.call !== undefined))
      throw new ModelError('The model returned an empty response. Try again or choose a different model.')
    if (json) {
      // Some local runtimes still emit a Markdown fence in JSON mode.
      const text = result.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
      try {
        JSON.parse(text)
      } catch {
        throw new InvalidModelJson('The model did not return valid JSON. Try again or choose a different model.')
      }
      yield text
    }
  } catch (error) {
    data.signal?.throwIfAborted()
    if (deadline.aborted)
      throw new ModelError('The model took too long to respond. Try again with a smaller request.')
    if (error instanceof ModelError) throw error
    throw new ModelError('The connection to the model failed. Check the provider and try again.')
  }
}
